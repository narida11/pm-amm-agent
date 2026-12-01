// resolve-market.cjs — selesaikan siklus hidup pasar Hari 2 (devnet):
// resolve (outcome dari data harga nyata) -> klaim residual LP -> tarik LP ->
// redeemPair -> claimWinnings. Konfirmasi via polling HTTP (websocket VM rusak).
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
const MARKET = new PublicKey("EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7");
const OUTCOME = "no"; // SOL $73.46 pada 16:53 WIB < strike $75 (Kraken OHLC 1m)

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

  const results = [];

  // 1) Resolve bila belum.
  if (!before.resolved) {
    results.push(await step(`resolveMarket(${OUTCOME})`, () => client.send.resolveMarket(MARKET, OUTCOME)));
  } else {
    console.log("market already resolved, winningSide =", before.winningSide);
  }

  // 2) Klaim residual LP (surplus sisi yang terakumulasi untuk LP).
  results.push(await step("claimLpResiduals", () => client.send.claimLpResiduals(MARKET)));

  // 3) Tarik seluruh LP shares.
  const lp = await client.fetchLpPosition(MARKET, kp.publicKey);
  if (lp && !lp.shares.isZero()) {
    results.push(await step("withdrawLiquidity(all shares)", () => client.send.withdrawLiquidity(MARKET, lp.shares)));
  } else {
    console.log("no LP shares to withdraw");
  }

  // 4) redeemPair untuk pasangan YES+NO yang seimbang.
  const mid = await snapshot(conn, client, kp);
  const pairRaw = Math.min(Math.round(mid.yes * 1e6), Math.round(mid.no * 1e6));
  console.log("MID:", JSON.stringify(mid), "pairRaw:", pairRaw);
  if (pairRaw > 0) {
    results.push(await step(`redeemPair(${pairRaw})`, () => client.send.redeemPair(MARKET, pairRaw)));
  }

  // 5) claimWinnings untuk sisa token sisi menang (NO).
  const pre = await snapshot(conn, client, kp);
  if (pre.no > 0) {
    results.push(await step("claimWinnings", () => client.send.claimWinnings(MARKET)));
  } else {
    console.log("no winning tokens left to claim");
  }

  const after = await snapshot(conn, client, kp);
  console.log("AFTER:", JSON.stringify(after));
  console.log("SUMMARY_JSON:", JSON.stringify({ before, after, results }));
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (e.signature) console.error("signature:", e.signature);
  process.exit(1);
});
