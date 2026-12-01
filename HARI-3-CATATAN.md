# Catatan Hari 3 — Orkestrator Jam-jaman Agen pm-AMM (devnet)

## Desain `agent-hourly.cjs`

Satu perintah (`node agent-hourly.cjs`) menjalankan SATU putaran lengkap agen,
dirancang untuk dipanggil berkala (mis. tiap jam oleh cron). Semua langkah
idempoten terhadap state yang tersimpan di `agent-state.json`:

```json
{ "lastMarket": { "pda": "...", "strike": 80, "endTsUnix": 1796126400, "resolved": false } }
```

Alur putaran:

1. **Resolve pasar sebelumnya** — bila `lastMarket` ada, belum `resolved`, dan
   `endTs` sudah lewat:
   - Harga penentu SOL diambil dari **Kraken OHLC 1 menit** pada menit `endTs`
     (harga *close* candle itu). Bila candle menit persis tidak ada, dipakai
     candle 1m terdekat sesudahnya dan dicatat di bukti. Bila harga sangat
     dekat dengan strike (selisih < 0,1%), keputusan tetap diambil dari close
     candle itu dan kedekatannya dicatat secara eksplisit.
   - Outcome: `close > strike` → YES menang, selain itu NO.
   - Klaim mengikuti pola `resolve-market.cjs` yang sudah terbukti:
     `resolveMarket` → `claimLpResiduals` → `withdrawLiquidity` (bila ada
     shares) → `redeemPair` (pasangan YES+NO seimbang) → `claimWinnings`
     (sisa token sisi menang). Tiap langkah dibungkus penangkap error
     (langkah yang tidak berlaku dilewati, bukan menggagalkan putaran).
   - PnL dihitung jujur: `recovered − outlay`, dengan outlay (seed + swap
     koreksi) dibaca dari baris bukti siklus pasar itu di
     `evidence-log.jsonl`. Baris `{"type":"resolution", ...}` ditambahkan ke
     log bukti dan `lastMarket.resolved` ditandai `true`.
2. **Cek saldo + faucet** — bila saldo mUSDC < 120, klaim faucet pm-AMM
   (`POST https://pm-amm-devnet.vercel.app/api/faucet`). Kegagalan klaim tidak
   menghentikan putaran selama saldo ≥ 55. Bila saldo < 55 sesudah upaya
   klaim: tulis baris `{"type":"skipped", ...}` ke log bukti, cetak peringatan
   jelas, dan akhiri tanpa membuat pasar.
3. **Siklus baru** — `agent-cycle.cjs` dijalankan sebagai child process
   (perilakunya tidak diubah): pasar 1 jam "SOL > strike kelipatan $5 di atas
   spot", seed 50 mUSDC pada harga nilai wajar Φ(d), swap koreksi maks
   5 mUSDC bila mispricing > 0,5 poin %. Sesudahnya `agent-state.json`
   diperbarui dari baris bukti terbaru + `endTs` on-chain.
4. **Dashboard + publikasi** — `build-dashboard.cjs` dijalankan,
   `dashboard.html` disalin ke `index.html`, lalu commit + push ke
   `github.com/narida11/pm-amm-agent` (GitHub Pages). Kegagalan push dicatat
   di stdout tetapi TIDAK menggagalkan putaran.
5. **Ringkasan** — satu blok di stdout: hasil resolve sebelumnya
   (outcome + PnL), pasar baru (PDA + strike + nilai wajar + harga pasar),
   dan saldo akhir.

Catatan teknis:

- Semua transaksi memakai patch `confirmTransaction` polling HTTP yang sama
  dengan `run-market.cjs` (websocket RPC di VM ini rusak, EPROTO).
- Orkestrator hanya menyelesaikan pasar yang tercatat di `agent-state.json`
  — yaitu pasar jam-jaman buatan agen sendiri. Pasar Hari 1
  `yABsQxCMnPMQ3j9ssut1S1WsaRfGPkk5JGvMsWxkqzG` (tanpa pertanyaan nyata)
  tidak pernah disentuh.
- Menjalankan manual: `cd ~/workspace/pm-amm-agent && node agent-hourly.cjs`
