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

## Resolusi & Klaim — HASIL FINAL (1 Des ±17.20 WIB)

Pasar "SOL > $75 pada 16:53 WIB" (`EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7`) di-resolve dan diklaim sampai tuntas oleh `resolve-market.cjs`.

- **Harga penentu:** SOL = **$73,46** pada 16:53 WIB (09:53 UTC) — Kraken SOLUSD OHLC 1 menit (candle 09:53Z: open 73,50 / high 73,51 / low 73,46 / close 73,46). Rentang 1 jam penuh 73,31–73,69, jauh di bawah strike $75 → **NO menang** (winningSide on-chain = 2).
- **Transaksi (semua finalized, err=null):**
  - resolveMarket(no): `JPfsdzk9Ghx73e1xfBSbE1unaU7MgvDNbTwnK9hSdoLtwk1xWEs5xZskvZ8nhVQpoVpuKFTzERKdSQMaKP5Smc4`
  - claimLpResiduals: `GWbgWjsMTJAMr2UtHu6Do2m2GQ18hcmY6Xxw7uRHNskokRpk2ivsW8qFYyKuz1qVXPrQ125TKfHdiU1QAjGxqHa` → wallet menerima residual LP 54,9 YES + 49,96 NO (di atas 4,936653 NO dari swap koreksi → total 54,9 NO).
  - redeemPair(54.899999 pasang): `2rtxL291zLG3XGLtynVkJ5KEG6Ajh92JNxYzELYRxgHZRM1D9C2gcCYUa4peZy1b5F9J8h9oXQtiqjTzY4cEppzw` → +54,899999 mUSDC. Sesudah itu tidak ada sisa token menang, jadi claimWinnings tidak diperlukan.
  - withdrawLiquidity ditolak program (simulasi gagal) — dan memang tidak ada lagi nilai di balik LP shares: vault pasar tersisa 0,000001 mUSDC (debu 1 raw unit), unclaimed excess = 0. Semua nilai yang bisa diklaim sudah keluar lewat residuals + redeemPair.
- **Hasil final pasar ini:** keluar 55 mUSDC (seed LP 50 + beli NO 5) → kembali **54,899999 mUSDC** → **PnL terealisasi −0,100001 mUSDC (± −0,10)**. Posisi NO agen menang sesuai nilai wajar; selisih kecilnya adalah biaya/gesekan pool.
- **Saldo wallet:** sebelum resolve 0,94137305 SOL · 890,1 mUSDC → sesudah **0,94135805 SOL · 944,999999 mUSDC** (fee 3 transaksi resolve run: 0,000015 SOL). Terhadap modal awal 1.000 mUSDC: sisa selisih 55,000001 mUSDC = 55 masih terkunci di pasar Hari 1 (`yABsQxCMnPMQ3j9ssut1S1WsaRfGPkk5JGvMsWxkqzG`) yang sengaja TIDAK di-resolve (tidak punya pertanyaan nyata) + rugi terealisasi pasar ini.
- Siklus hidup pasar Hari 2 dengan demikian LENGKAP: buat → seed → dagang koreksi → resolve → klaim, semua terverifikasi on-chain.
