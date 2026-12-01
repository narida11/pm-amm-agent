# HARI 2 — Mesin Nilai Wajar + Siklus Agen (1 Des 2026, sore WIB)

## Yang dibangun

1. **`fair-value.cjs`** — mesin nilai wajar pasar biner "aset > strike K pada T":
   - Model Gaussian pm-AMM tanpa drift: `P = Φ(d)`, `d = ln(S/K) / (σ·√T)`, Φ via erf (aproksimasi Abramowitz–Stegun).
   - Spot live tanpa kunci, berurutan: Binance → CoinGecko → Kraken → Coinbase.
     (Binance **geo-block** dari VM ini — fallback terbukti bekerja: spot dari CoinGecko.)
   - σ terealisasi: tutup harian 31 hari → stdev log-return harian (sampel, n−1) → tahunan ×√365.
     Sumber vol berurutan: Binance klines → Kraken OHLC 1440 → Coinbase candles → CoinGecko market_chart. (Yang terpakai: Kraken.)
   - `formatEvidence()` mencetak semua angka yang dipakai; mode CLI `node fair-value.cjs` untuk cek cepat.
2. **`agent-cycle.cjs`** — satu siklus agen penuh:
   - Ambil spot + σ → strike K = kelipatan $5 terdekat **di atas** spot → T = 3600 detik.
   - Hitung nilai wajar → buat pasar pm-AMM (seed 50 mUSDC, harga awal = nilai wajar) →
     baca harga pasar on-chain → catat selisih → lawan mispricing > 0,5 poin % dengan swap koreksi maks 5 mUSDC →
     tulis bukti ke `evidence-log.jsonl` + ringkasan stdout.
   - Patch konfirmasi polling HTTP disalin persis dari `run-market.cjs` (websocket RPC VM rusak/EPROTO).

## Temuan penting: batas harga seed program

Percobaan pertama gagal: `InvalidPrice (6009)` — program pm-AMM hanya menerima harga seed
**[100, 9900] bps** (dokumentasi SDK `CreateMarketInput.initialPriceBps`). Nilai wajar siklus ini
2 bps, di luar rentang. Perilaku agen: pasar dibuka di batas terdekat (100 bps), selisihnya dicatat
sebagai mispricing, lalu dilawan dengan swap koreksi — persis pola "buka sedekat mungkin ke nilai
wajar, dagangkan sisanya".

## Angka siklus pertama (1 Des ±15.53 WIB)

| Besaran | Nilai |
|---|---|
| Spot SOL (CoinGecko) | $73,21 |
| Strike K | $75,00 (kelipatan 5 di atas spot) |
| Vol harian | 3,322% (30 log-return, Kraken OHLC) |
| σ tahunan | 0,6347 (63,5%) |
| σ·√T (T = 1 jam) | 0,006781 |
| d | −3,5623 |
| **Nilai wajar YES** | **0,018% (2 bps)** |
| Harga seed terpakai | 100 bps (clamp minimum program) |
| Harga pasar terbaca on-chain | 1,00% |
| Selisih vs nilai wajar | +0,98 poin % (YES kemahalan) |
| Swap koreksi | beli NO 5 mUSDC (`usdcToNo`, minOut 4.887.290 raw) |
| Harga pasar sesudah swap | 0,53% (bergerak menuju nilai wajar) |

## Pasar siklus pertama

- Nama: **"SOL > $75 pada 16:53 WIB"** (expiry 1 jam dari pembuatan)
- PDA: `EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7` (market id 1569709326288)
- Seed: 50 mUSDC dari wallet agen.

## Verifikasi on-chain (independen, HTTP RPC — bukan lewat SDK)

- `getAccountInfo`: akun ADA di devnet, owner = program pm-AMM `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, nama pasar terbaca di data akun.
- `getSignaturesForAddress`: 2 transaksi **finalized, err = null** (createMarket+deposit, lalu swap):
  - `5EkmDB3efLjWBKfrjC8SyopE6gVCFxbjrCKgnXDzguYCDTbXLPKP1kzkhAG6QyBP2JAyupR8G9ot2Cjp4LuuFyJd`
  - `3qSsSwAyJgVj7qXo1qcgrpnxEtjkvZaDrUmDbQb59pYJPGwb7ZKCDd9zxJSW82eq4YnrR313ejWcYRvEDkjz1YK6`

## Saldo wallet sesudah siklus

- Awal siklus: 0,9707 SOL · 945,05 mUSDC
- Akhir siklus: **0,9414 SOL · 890,1 mUSDC** (keluar 50 seed + 5 swap koreksi + fee/rent SOL)

## Bukti

- `evidence-log.jsonl` — 1 baris JSON lengkap siklus pertama (spot, strike, σ, d, fairValue,
  marketPrice, trade, marketPda, sumber harga, saldo akhir).
- Swap tambahan memang dipakai (5 mUSDC beli NO) — alasannya: harga seed minimum program
  (100 bps) membuat YES terbuka 0,98 poin % di atas nilai wajar (2 bps); membeli NO adalah
  perdagangan nilai wajar melawan mispricing itu, dan harga pasar terbukti bergerak 1,00% → 0,53%.

## Catatan lanjutan

- Strike 1 jam dengan kelipatan $5 hampir selalu menghasilkan nilai wajar ekstrem (jauh dari 50%)
  karena σ·√T 1 jam hanya ±0,68% sementara jarak strike ±2,4%. Untuk demo yang lebih hidup,
  pertimbangkan horizon lebih panjang (mis. 24 jam) atau strike lebih rapat di siklus berikutnya.
- Semua DEVNET. `run-market.cjs`/`index.cjs` tidak diubah; tidak ada wallet baru.
