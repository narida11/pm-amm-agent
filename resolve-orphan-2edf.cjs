// resolve-orphan-2edf.cjs — resolve MANUAL pasar yatim 2EDf... (devnet).
// Pasar "SOL > $75 pada 18:25 WIB" (strike $75, endTs 18:25:15 WIB) terlewat
// orkestrator jam-jaman (run 18:21 membuka pasar baru sebelum pasar ini berakhir).
// Harga penentu: Kraken SOLUSD OHLC 1m candle 2026-12-01T11:25:00Z:
//   open 73.68, high 73.68, low 73.61, close 73.66 -> < strike $75 -> NO menang.
// Pola klaim persis resolve-market.cjs: resolve -> claimLpResiduals -> withdraw ->
// redeemPair -> claimWinnings. Konfirmasi via polling HTTP (websocket VM rusak).
// Setelah sukses: tulis baris "resolution" ke evidence-log.jsonl (format sama dengan
// resolusi pasar Hari 2 EmQX...).
const fs = require("fs");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");

// Patch: ganti confirmTransaction (websocket) dengan polling getSignatureStatuses (HTTP).
Connection.prototype.confirmTransaction = async function (strategy, commitment) {
  const signature = typeof strategy === "string" ? strategy : strategy.signature;
  const start = Date.now();
  const timeout = 120000;
  while (Date.now() - start < timeout) {
    const { value } = await this.getSignatureStatuses([signature]);
    const st = value && value[0];
    if (st) {
      if (st.err) {
        const e = new Error("Transaction failed: " + JSON.stringify(st.err));
        e.signature = signature;
        throw e;
      }
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") {
        return { context: { slot: st.slot }, value: { err: null } };
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  const e = new Error("confirm timeout for " + signature);
  e.signature = signature;
  throw e;
};

const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const MARKET = new PublicKey("2EDf3aSaR56E97PTBL45sAjjX3xViBhttaGoGVJn6SVu");
const OUTCOME = "no"; // SOL $73.66 pada 18:25 WIB < strike $75 (Kraken OHLC 1m)
const SETTLING_PRICE = 73.66;
const SETTLING_DETAIL =
  "Kraken SOLUSD OHLC 1m candle 2026-12-01T11:25:00Z: open 73.68, high 73.68, low 73.61, close 73.66; rentang menit itu 73.61-73.68, jauh di bawah strike 75";
const OUTLAY = 55; // seed 50 + koreksi beli NO 5 mUSDC

async function tokRaw(conn, mint, owner) {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    return Number((await conn.getTokenAccountBalance(ata)).value.amount);
  } catch {
    return 0;
  }
}

async function snapshot(conn, client, kp) {
  const m = await client.fetchMarket(MARKET);
  const lp = await client.fetchLpPosition(MARKET, kp.publicKey);
  return {
    sol: (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL,
    mUsdc: (await tokRaw(conn, USDC_MINT, kp.publicKey)) / 1e6,
    yes: (await tokRaw(conn, m.yesMint, kp.publicKey)) / 1e6,
    no: (await tokRaw(conn, m.noMint, kp.publicKey)) / 1e6,
    lpShares: lp ? lp.shares.toString() : "0",
    resolved: m.resolved,
    winningSide: m.winningSide,
  };
}

async function step(label, fn) {
  try {
    const sig = await fn();
    console.log(`OK   ${label}: ${sig}`);
    return { label, ok: true, signature: sig };
  } catch (e) {
    console.log(`SKIP ${label}: ${e.message.split("\n")[0]}`);
    return { label, ok: false, error: e.message.split("\n")[0] };
  }
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const before = await snapshot(conn, client, kp);
  console.log("BEFORE:", JSON.stringify(before));
  if (before.resolved) {
    console.log("pasar SUDAH resolved on-chain (winningSide =", before.winningSide, ") — lanjut klaim saja");
  }

  const results = [];
  const signatures = {};

  if (!before.resolved) {
    const r = await step(`resolveMarket(${OUTCOME})`, () => client.send.resolveMarket(MARKET, OUTCOME));
    results.push(r);
    if (r.ok) signatures.resolve = r.signature;
    if (!r.ok) throw new Error("resolveMarket gagal: " + r.error);
  }

  const r2 = await step("claimLpResiduals", () => client.send.claimLpResiduals(MARKET));
  results.push(r2);
  if (r2.ok) signatures.claimLpResiduals = r2.signature;

  const lp = await client.fetchLpPosition(MARKET, kp.publicKey);
  if (lp && !lp.shares.isZero()) {
    const r3 = await step("withdrawLiquidity(all shares)", () => client.send.withdrawLiquidity(MARKET, lp.shares));
    results.push(r3);
    if (r3.ok) signatures.withdrawLiquidity = r3.signature;
  } else {
    console.log("no LP shares to withdraw");
  }

  const mid = await snapshot(conn, client, kp);
  const pairRaw = Math.min(Math.round(mid.yes * 1e6), Math.round(mid.no * 1e6));
  console.log("MID:", JSON.stringify(mid), "pairRaw:", pairRaw);
  if (pairRaw > 0) {
    const r4 = await step(`redeemPair(${pairRaw})`, () => client.send.redeemPair(MARKET, pairRaw));
    results.push(r4);
    if (r4.ok) signatures.redeemPair = r4.signature;
  }

  const pre = await snapshot(conn, client, kp);
  if (pre.no > 0) {
    const r5 = await step("claimWinnings", () => client.send.claimWinnings(MARKET));
    results.push(r5);
    if (r5.ok) signatures.claimWinnings = r5.signature;
  } else {
    console.log("no winning tokens left to claim");
  }

  const after = await snapshot(conn, client, kp);
  console.log("AFTER:", JSON.stringify(after));

  const recovered = after.mUsdc - before.mUsdc;
  const pnl = recovered - OUTLAY;
  const entry = {
    type: "resolution",
    ts: new Date().toISOString(),
    marketPda: MARKET.toBase58(),
    marketName: "SOL > $75 pada 18:25 WIB",
    outcome: OUTCOME,
    winningSide: 2,
    strike: 75,
    settlingPrice: SETTLING_PRICE,
    settlingPriceDetail: SETTLING_DETAIL,
    priceSource: "kraken-ohlc-1m",
    balanceBefore: { sol: before.sol, mUsdc: before.mUsdc },
    balanceAfter: { sol: after.sol, mUsdc: after.mUsdc },
    recoveredMUsdc: recovered,
    outlayMUsdc: OUTLAY,
    pnlMUsdc: pnl,
    solFeeThisRun: before.sol - after.sol,
    signatures,
    network: "devnet",
  };
  fs.appendFileSync("./evidence-log.jsonl", JSON.stringify(entry) + "\n");
  console.log("RESOLUTION_ENTRY:", JSON.stringify(entry));
  console.log("SUMMARY_JSON:", JSON.stringify({ before, after, results }));
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (e.signature) console.error("signature:", e.signature);
  process.exit(1);
});
