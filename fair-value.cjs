// fair-value.cjs — mesin nilai wajar untuk pasar biner pm-AMM.
//
// Model: pasar "harga aset > strike K pada waktu T" dinilai dengan asumsi
// log-harga Gaussian tanpa drift (asumsi yang sama yang dipakai pm-AMM):
//
//     P(YES) = Φ(d),   d = ln(S/K) / (σ · √T)
//
//   S = harga spot live, K = strike, σ = volatilitas tahunan terealisasi,
//   T = sisa waktu ke expiry dalam TAHUN, Φ = CDF normal baku.
//
// Sumber data publik tanpa kunci (dicoba berurutan, yang pertama berhasil dipakai):
//   spot : Binance → CoinGecko → Kraken → Coinbase
//   vol  : Binance klines 1d → Kraken OHLC 1440 → Coinbase candles 86400 → CoinGecko
// (Binance geo-block dari sebagian jaringan — fallback memang diperlukan.)

"use strict";

// ---------- matematika ----------

// erf via aproksimasi Abramowitz–Stegun 7.1.26 (|ε| ≤ 1.5e-7)
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

// Nilai wajar pasar biner "S_T > K".
// T_years dalam tahun, sigma = volatilitas tahunan.
function fairValueBinary({ S, K, sigma, T_years }) {
  if (!(S > 0) || !(K > 0)) throw new Error("S dan K harus > 0");
  if (!(sigma > 0)) throw new Error("sigma harus > 0");
  if (!(T_years > 0)) throw new Error("T_years harus > 0");
  const d = Math.log(S / K) / (sigma * Math.sqrt(T_years));
  const p = normCdf(d);
  return { d, fairValue: p };
}

// Volatilitas terealisasi dari deret harga tutup harian.
// closes: array harga (urutan lama → baru), minimal 3 titik.
// Mengembalikan stdev log-return harian (sample, n-1) dan versi tahunan (×√365).
function realizedVol(closes) {
  if (!Array.isArray(closes) || closes.length < 3) {
    throw new Error("butuh minimal 3 harga tutup harian");
  }
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    if (!(closes[i] > 0) || !(closes[i - 1] > 0)) throw new Error("harga tidak valid");
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const n = rets.length;
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const variance = rets.reduce((a, r) => a + (r - mean) * (r - mean), 0) / (n - 1);
  const sigmaDaily = Math.sqrt(variance);
  return { sigmaDaily, sigmaAnnual: sigmaDaily * Math.sqrt(365), samples: n };
}

// ---------- sumber data ----------

async function fetchJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Harga spot SOL/USD. Mengembalikan { price, source }.
async function getSpot() {
  const attempts = [
    async () => {
      const j = await fetchJson("https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT");
      if (j.code) throw new Error(j.msg || "binance error");
      return { price: Number(j.price), source: "binance" };
    },
    async () => {
      const j = await fetchJson("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd");
      return { price: Number(j.solana.usd), source: "coingecko" };
    },
    async () => {
      const j = await fetchJson("https://api.kraken.com/0/public/Ticker?pair=SOLUSD");
      if (j.error && j.error.length) throw new Error(j.error.join(","));
      return { price: Number(j.result.SOLUSD.c[0]), source: "kraken" };
    },
    async () => {
      const j = await fetchJson("https://api.exchange.coinbase.com/products/SOL-USD/ticker");
      return { price: Number(j.price), source: "coinbase" };
    },
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      const out = await attempt();
      if (Number.isFinite(out.price) && out.price > 0) return out;
      errors.push(`${out.source}: harga tidak valid`);
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error("semua sumber spot gagal: " + errors.join(" | "));
}

// Harga tutup harian SOL/USD, 31 titik terakhir (lama → baru).
// Mengembalikan { closes, source }.
async function getDailyCloses() {
  const attempts = [
    async () => {
      const j = await fetchJson("https://api.binance.com/api/v3/klines?symbol=SOLUSDT&interval=1d&limit=31");
      if (!Array.isArray(j)) throw new Error((j && j.msg) || "binance klines error");
      return { closes: j.map((k) => Number(k[4])), source: "binance-klines-1d" };
    },
    async () => {
      const j = await fetchJson("https://api.kraken.com/0/public/OHLC?pair=SOLUSD&interval=1440");
      if (j.error && j.error.length) throw new Error(j.error.join(","));
      const rows = j.result.SOLUSD.slice(-31);
      return { closes: rows.map((r) => Number(r[4])), source: "kraken-ohlc-1440" };
    },
    async () => {
      const end = new Date();
      const start = new Date(end.getTime() - 31 * 86400 * 1000);
      const url =
        "https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=86400" +
        `&start=${start.toISOString()}&end=${end.toISOString()}`;
      const j = await fetchJson(url);
      if (!Array.isArray(j)) throw new Error("coinbase candles error");
      // Coinbase mengembalikan terbaru → terlama; kolom: [time, low, high, open, close, volume]
      const rows = j.slice(0, 31).reverse();
      return { closes: rows.map((r) => Number(r[4])), source: "coinbase-candles-86400" };
    },
    async () => {
      const j = await fetchJson(
        "https://api.coingecko.com/api/v3/coins/solana/market_chart?vs_currency=usd&days=30"
      );
      if (!j.prices || !j.prices.length) throw new Error("coingecko market_chart kosong");
      // Ambil harga terakhir per hari UTC sebagai tutup harian.
      const byDay = new Map();
      for (const [ts, price] of j.prices) {
        const day = new Date(ts).toISOString().slice(0, 10);
        byDay.set(day, price);
      }
      const closes = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((e) => e[1]);
      return { closes, source: "coingecko-market_chart-30d" };
    },
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      const out = await attempt();
      if (out.closes.length >= 10 && out.closes.every((c) => Number.isFinite(c) && c > 0)) return out;
      errors.push(`${out.source}: hanya ${out.closes.length} titik valid`);
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error("semua sumber volatilitas gagal: " + errors.join(" | "));
}

// ---------- bukti ----------

// Ringkasan terbaca manusia atas semua angka yang dipakai dalam satu penilaian.
function formatEvidence({ asset, S, K, sigmaDaily, sigmaAnnual, T_seconds, d, fairValue, priceSource, volSource, samples }) {
  const T_years = T_seconds / (365 * 24 * 3600);
  const lines = [
    `aset        : ${asset}`,
    `spot S      : $${S.toFixed(4)}  (sumber: ${priceSource})`,
    `strike K    : $${K.toFixed(2)}`,
    `vol harian  : ${(sigmaDaily * 100).toFixed(3)}%  dari ${samples} log-return harian (sumber: ${volSource})`,
    `vol tahunan : σ = ${sigmaAnnual.toFixed(4)}  (${(sigmaAnnual * 100).toFixed(1)}%)`,
    `horizon T   : ${T_seconds} detik = ${T_years.toExponential(3)} tahun`,
    `σ·√T        : ${(sigmaAnnual * Math.sqrt(T_years)).toFixed(6)}`,
    `d           : ln(S/K)/(σ√T) = ${d.toFixed(4)}`,
    `nilai wajar : Φ(d) = ${(fairValue * 100).toFixed(2)}%  (${Math.round(fairValue * 10000)} bps)`,
  ];
  return lines.join("\n");
}

module.exports = {
  erf,
  normCdf,
  fairValueBinary,
  realizedVol,
  getSpot,
  getDailyCloses,
  formatEvidence,
};

// Mode CLI: `node fair-value.cjs` → cetak contoh penilaian langsung dari data live.
if (require.main === module) {
  (async () => {
    const spot = await getSpot();
    const closesData = await getDailyCloses();
    const vol = realizedVol(closesData.closes);
    const S = spot.price;
    const K = (Math.floor(S / 5) + 1) * 5;
    const T_seconds = 3600;
    const { d, fairValue } = fairValueBinary({ S, K, sigma: vol.sigmaAnnual, T_years: T_seconds / (365 * 24 * 3600) });
    console.log(
      formatEvidence({
        asset: "SOL",
        S,
        K,
        sigmaDaily: vol.sigmaDaily,
        sigmaAnnual: vol.sigmaAnnual,
        T_seconds,
        d,
        fairValue,
        priceSource: spot.source,
        volSource: closesData.source,
        samples: vol.samples,
      })
    );
  })().catch((e) => {
    console.error("FAILED:", e.message);
    process.exit(1);
  });
}
