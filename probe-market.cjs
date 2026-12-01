// probe-market.cjs — baca status pasar + posisi wallet (read-only)
const fs = require("fs");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient, deriveYesMint, deriveNoMint } = require("@pm-amm/sdk");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const MARKET = new PublicKey(process.argv[2] || "EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7");

async function tokBal(conn, mint, owner) {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    const b = await conn.getTokenAccountBalance(ata);
    return { ata: ata.toBase58(), raw: b.value.amount, ui: b.value.uiAmount };
  } catch {
    return { ata: ata.toBase58(), raw: "0", ui: 0 };
  }
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const m = await client.fetchMarket(MARKET);
  if (!m) { console.log("market not found"); return; }
  console.log("market keys:", Object.keys(m).join(","));
  console.log(JSON.stringify(m, (k, v) => (v && v._isBN ? v.toString() : v), 2).slice(0, 2500));

  const lp = await client.fetchLpPosition(MARKET, kp.publicKey);
  console.log("lpPosition:", lp ? JSON.stringify(lp, (k, v) => (v && v._isBN ? v.toString() : v), 2) : null);

  const yesMint = deriveYesMint(PROGRAM_ID, MARKET);
  const noMint = deriveNoMint(PROGRAM_ID, MARKET);
  console.log("yesMint:", yesMint.toBase58(), " noMint:", noMint.toBase58());
  console.log("SOL:", (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL);
  console.log("mUSDC:", await tokBal(conn, USDC_MINT, kp.publicKey));
  console.log("YES:", await tokBal(conn, yesMint, kp.publicKey));
  console.log("NO:", await tokBal(conn, noMint, kp.publicKey));
}

main().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
