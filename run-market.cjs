// run-market.cjs — buat pasar devnet pertama + beli YES.
// Sama seperti index.cjs quickstart, tapi:
//  - lewati faucet/airdrop (saldo sudah cukup: 1.000 mUSDC + 1 SOL terverifikasi)
//  - konfirmasi transaksi via polling HTTP (websocket RPC di VM ini rusak: EPROTO)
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
const { i80f48ToNumber, priceFromReserves, estimateSwapOutput } = require("@pm-amm/sdk/math");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function marketState(m) {
  const now = Math.floor(Date.now() / 1000);
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const x = i80f48ToNumber(m.reserveYes) * (lEff / lLast);
  const y = i80f48ToNumber(m.reserveNo) * (lEff / lLast);
  return { x, y, lEff, price: priceFromReserves(x, y, lEff) };
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  console.log(`wallet  ${kp.publicKey.toBase58()}`);

  const sol = await conn.getBalance(kp.publicKey);
  const ata = getAssociatedTokenAddressSync(USDC_MINT, kp.publicKey);
  const usdc = Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  console.log(`balance ${(sol / LAMPORTS_PER_SOL).toFixed(3)} SOL · ${usdc} mUSDC`);
  if (sol < 0.05 * LAMPORTS_PER_SOL || usdc < 50) throw new Error("saldo tidak cukup");

  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const { marketId, marketPda } = await client.send.createMarket({
    name: `Quickstart ${new Date().toISOString().slice(0, 16)}`,
    durationSecs: 3600,
    initialPriceBps: 5000,
    depositUsdc: 50,
  });
  const market = new PublicKey(marketPda);
  console.log(`market  ${marketPda} (id ${marketId})`);

  let m = await client.fetchMarket(market);
  const before = marketState(m);
  console.log(`YES     ${(before.price * 100).toFixed(2)}%`);

  const amountIn = 5_000_000;
  const { output } = estimateSwapOutput(before.x, before.y, before.lEff, amountIn * 0.98, "yes");
  const minOut = Math.floor(output * 0.99);
  await client.send.swap(market, "usdcToYes", amountIn, minOut);
  console.log(`swap    bought YES with 5 mUSDC (minOut ${minOut})`);

  await sleep(1500);
  m = await client.fetchMarket(market);
  const after = marketState(m);
  console.log(`YES now ${(after.price * 100).toFixed(2)}%`);
  console.log(`app     https://pm-amm-devnet.vercel.app (connect wallet / cari market ${marketPda})`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (e.signature) console.error("signature:", e.signature);
  process.exit(1);
});
