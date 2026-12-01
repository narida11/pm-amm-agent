// probe-withdraw.cjs — kenapa withdrawLiquidity gagal? simulasi + baca log program.
const fs = require("fs");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient, buildWithdrawLiquidity } = require("@pm-amm/sdk");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const MARKET = new PublicKey("EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7");

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const m = await client.fetchMarket(MARKET);
  const vaultBal = await conn.getTokenAccountBalance(m.vault);
  console.log("vault mUSDC balance:", vaultBal.value.uiAmount, "raw:", vaultBal.value.amount);
  console.log("totalLpShares:", m.totalLpShares.toString(), "resolved:", m.resolved, "winningSide:", m.winningSide);
  console.log("unclaimedExcessYes:", m.unclaimedExcessYes.toString(), "unclaimedExcessNo:", m.unclaimedExcessNo.toString());

  const lp = await client.fetchLpPosition(MARKET, kp.publicKey);
  console.log("lp shares:", lp.shares.toString(), "excessYes:", lp.excessYes.toString(), "excessNo:", lp.excessNo.toString());

  // Bangun instruksi withdraw dan simulasikan untuk melihat log error program.
  const ctx = { programId: PROGRAM_ID, provider, authority: kp.publicKey, usdcMint: USDC_MINT };
  try {
    const ix = await buildWithdrawLiquidity(ctx, MARKET, lp.shares);
    const { Transaction } = require("@solana/web3.js");
    const tx = new Transaction().add(ix);
    tx.feePayer = kp.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const sim = await conn.simulateTransaction(tx, [kp]);
    console.log("sim err:", JSON.stringify(sim.value.err));
    console.log("sim logs:", (sim.value.logs || []).join("\n"));
  } catch (e) {
    console.log("build/simulate threw:", e.message);
  }
}

main().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
