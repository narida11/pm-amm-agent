// agent-cycle.cjs — SATU siklus agen "Agen Bukti" pm-AMM (devnet):
//   1. ambil spot SOL + volatilitas terealisasi dari API publik (fair-value.cjs)
//   2. strike K = kelipatan $5 terdekat DI ATAS spot; horizon T = 1 jam
//   3. hitung nilai wajar P = Φ( ln(S/K) / (σ√T) )
//   4. buat pasar pm-AMM dengan harga awal = nilai wajar, seed 50 mUSDC
//   5. baca kembali harga pasar on-chain, catat selisih vs nilai wajar
//   6. tulis bukti ke evidence-log.jsonl + ringkasan terbaca manusia di stdout
//
// DEVNET SAJA. Konfirmasi transaksi via polling HTTP (websocket RPC VM rusak —
// patch yang sama persis dengan run-market.cjs).
const fs = require("fs");
const path = require("path");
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
const fv = require("./fair-value.cjs");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const DURATION_SECS = 3600; // 1 jam (≥ 300 detik sesuai aturan on-chain)
const DEPOSIT_USDC = 50;
const EVIDENCE_FILE = path.join(__dirname, "evidence-log.jsonl");

// Harga pasar saat ini dari cadangan on-chain, diskalakan ke L efektif sekarang
// (pola yang sama dengan run-market.cjs).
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

function wibTimeString(date) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

async function main() {
  const startedAt = new Date();

  // --- 1+2+3: data live, strike, nilai wajar ---
  const spot = await fv.getSpot();
  const closesData = await fv.getDailyCloses();
  const vol = fv.realizedVol(closesData.closes);
  const S = spot.price;
  const K = (Math.floor(S / 5) + 1) * 5; // kelipatan 5 terdekat DI ATAS spot
  const T_years = DURATION_SECS / (365 * 24 * 3600);
  const { d, fairValue } = fv.fairValueBinary({ S, K, sigma: vol.sigmaAnnual, T_years });
  const fairBps = Math.round(fairValue * 10000);
  // Program pm-AMM hanya menerima harga seed di [100, 9900] bps (SDK CreateMarketInput).
  // Nilai wajar di luar rentang itu dibuka pada batas terdekat; selisihnya dicatat
  // sebagai mispricing dan dilawan dengan swap koreksi sesudah pasar jadi.
  const initialPriceBps = Math.min(9900, Math.max(100, fairBps));
  const seedClamped = initialPriceBps !== fairBps;

  console.log("=== SIKLUS AGEN pm-AMM (devnet) ===");
  console.log(
    fv.formatEvidence({
      asset: "SOL",
      S,
      K,
      sigmaDaily: vol.sigmaDaily,
      sigmaAnnual: vol.sigmaAnnual,
      T_seconds: DURATION_SECS,
      d,
      fairValue,
      priceSource: spot.source,
      volSource: closesData.source,
      samples: vol.samples,
    })
  );

  // --- koneksi + saldo ---
  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  const solBefore = await conn.getBalance(kp.publicKey);
  const ata = getAssociatedTokenAddressSync(USDC_MINT, kp.publicKey);
  const usdcBefore = Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  console.log(`wallet      : ${kp.publicKey.toBase58()}`);
  console.log(`saldo awal  : ${(solBefore / LAMPORTS_PER_SOL).toFixed(4)} SOL · ${usdcBefore} mUSDC`);
  if (usdcBefore < DEPOSIT_USDC) throw new Error("mUSDC tidak cukup untuk seed 50");
  if (solBefore < 0.05 * LAMPORTS_PER_SOL) throw new Error("SOL devnet tidak cukup untuk fee/rent");

  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  // --- 4: buat pasar pada harga nilai wajar ---
  const expiry = new Date(startedAt.getTime() + DURATION_SECS * 1000);
  const name = `SOL > $${K} pada ${wibTimeString(expiry)} WIB`;
  console.log(`pasar       : "${name}" · seed ${DEPOSIT_USDC} mUSDC · harga awal ${initialPriceBps} bps${seedClamped ? ` (nilai wajar ${fairBps} bps di luar rentang seed program [100, 9900] → dibuka di batas terdekat)` : ""}`);
  const { marketId, marketPda } = await client.send.createMarket({
    name,
    durationSecs: DURATION_SECS,
    initialPriceBps,
    depositUsdc: DEPOSIT_USDC,
  });
  const market = new PublicKey(marketPda);
  console.log(`marketPda   : ${marketPda} (id ${marketId})`);

  // --- 5: baca kembali harga pasar on-chain ---
  const m = await client.fetchMarket(market);
  const state = marketState(m);
  const marketPrice = state.price;
  const diff = marketPrice - fairValue;
  console.log(`harga pasar : ${(marketPrice * 100).toFixed(2)}%  (dibaca dari cadangan on-chain)`);
  console.log(`selisih     : ${(diff * 100).toFixed(2)} poin % vs nilai wajar`);

  // --- 5b: lawan mispricing residual (maks 5 mUSDC, sesuai batas tugas) ---
  // Pasar membuka di atas nilai wajar → sisi NO terlalu murah → beli NO.
  // Pasar membuka di bawah nilai wajar → beli YES. Ambang 0,5 poin %.
  const TRADE_USDC = 5;
  const THRESHOLD = 0.005;
  let trade = null;
  let marketPriceAfterTrade = null;
  if (Math.abs(diff) > THRESHOLD) {
    const side = diff > 0 ? "no" : "yes";
    const direction = diff > 0 ? "usdcToNo" : "usdcToYes";
    const amountIn = TRADE_USDC * 1_000_000; // raw 6 desimal
    const { output } = estimateSwapOutput(state.x, state.y, state.lEff, amountIn * 0.98, side);
    const minOut = Math.floor(output * 0.99);
    await client.send.swap(market, direction, amountIn, minOut);
    trade = { direction, side, amountUsdc: TRADE_USDC, amountInRaw: amountIn, expectedOutRaw: output, minOutRaw: minOut };
    console.log(`swap koreksi: beli ${side.toUpperCase()} ${TRADE_USDC} mUSDC (minOut ${minOut}) — pasar ${diff > 0 ? "di atas" : "di bawah"} nilai wajar`);
    const m2 = await client.fetchMarket(market);
    marketPriceAfterTrade = marketState(m2).price;
    console.log(`harga pasar sesudah swap: ${(marketPriceAfterTrade * 100).toFixed(2)}%`);
  }

  const action = trade
    ? `create_market(seed ${initialPriceBps} bps${seedClamped ? ", clamped dari nilai wajar " + fairBps + " bps" : ""}); swap koreksi ${trade.direction} ${TRADE_USDC} mUSDC melawan mispricing`
    : `create_market(seed ${initialPriceBps} bps); no_trade (selisih dalam ambang 0,5 poin %)`;

  // --- saldo akhir ---
  const solAfter = await conn.getBalance(kp.publicKey);
  const usdcAfter = Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);

  // --- 6: bukti ---
  const entry = {
    ts: startedAt.toISOString(),
    tsWIB: startedAt.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }),
    asset: "SOL",
    spot: S,
    strike: K,
    sigma: vol.sigmaAnnual,
    sigmaDaily: vol.sigmaDaily,
    volSamples: vol.samples,
    T_seconds: DURATION_SECS,
    T_years,
    d,
    fairValue,
    fairValueBps: fairBps,
    initialPriceBps,
    seedClamped,
    marketPrice,
    diff,
    trade,
    marketPriceAfterTrade,
    action,
    marketName: name,
    marketPda: String(marketPda),
    marketId: String(marketId),
    depositUsdc: DEPOSIT_USDC,
    priceSource: spot.source,
    volSource: closesData.source,
    wallet: kp.publicKey.toBase58(),
    balanceAfter: { sol: solAfter / LAMPORTS_PER_SOL, mUsdc: usdcAfter },
    network: "devnet",
  };
  fs.appendFileSync(EVIDENCE_FILE, JSON.stringify(entry) + "\n");

  console.log("--- ringkasan ---");
  console.log(`aksi        : ${action}`);
  console.log(`bukti       : 1 baris ditambahkan ke evidence-log.jsonl`);
  console.log(`saldo akhir : ${(solAfter / LAMPORTS_PER_SOL).toFixed(4)} SOL · ${usdcAfter} mUSDC`);
  console.log(`app         : https://pm-amm-devnet.vercel.app (cari market ${marketPda})`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (e.signature) console.error("signature:", e.signature);
  process.exit(1);
});
