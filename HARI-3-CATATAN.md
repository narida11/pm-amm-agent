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

## Hasil uji jalan — 1 Des 2026, 17.25 WIB

`node agent-hourly.cjs` dijalankan SATU kali penuh dari keadaan awal
(`agent-state.json` belum ada). Alur yang terbukti bekerja:

- Tidak ada pasar sebelumnya di state → langkah resolve dilewati dengan benar.
- Saldo awal 0,9414 SOL · 945,00 mUSDC (≥ 120) → faucet tidak diklaim.
- Siklus baru (`agent-cycle.cjs` sebagai child process) membuat pasar
  jam-jaman pertama:
  - **PDA: `2EDf3aSaR56E97PTBL45sAjjX3xViBhttaGoGVJn6SVu`** (id 158107457834647)
  - Nama: "SOL > $75 pada 18:25 WIB" — spot $73,40 (CoinGecko),
    strike $75, σ tahunan 0,6351 (Kraken OHLC harian, 30 sampel),
    d = −3,1778, **nilai wajar YES 0,074% (7 bps)**.
  - Nilai wajar di bawah batas seed program [100, 9900] bps → pasar dibuka di
    100 bps (harga YES 1,00%), mispricing +0,93 poin % dilawan dengan swap
    koreksi beli NO 5 mUSDC → harga pasar 0,53%.
  - Outlay putaran persis 55 mUSDC (seed 50 + koreksi 5), sesuai batas.
- `agent-state.json` terisi: `{pda: 2EDf3a…, strike: 75,
  endTsUnix: 1796124315 (= 18:25:15 WIB, tepat 1 jam sesudah dibuat),
  resolved: false}`.
- **Verifikasi on-chain independen** (getAccountInfo via HTTP RPC): akun
  pasar ada di devnet, owner = program pm-AMM
  `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.
- Dashboard ter-regenerasi (pasar baru tampil di `dashboard.html`/`index.html`)
  dan ter-push sebagai commit `9c6a17a`.
- Saldo akhir putaran: **0,9120 SOL · 890,05 mUSDC** (SOL berkurang ±0,0294
  untuk fee + rent pembuatan pasar).

Putaran berikutnya (sesudah 18:25 WIB) akan me-resolve pasar ini dari harga
Kraken menit 18:25, mengklaim hasilnya, lalu membuka pasar jam berikutnya —
tanpa campur tangan manual.

## CACAT JADWAL 1 Des 18.21 WIB — pasar yatim + perbaikan

Yang terjadi: putaran otomatis pertama (cron 18:21) berjalan **sebelum** pasar
`2EDf…` berakhir (18:25:15). Langkah resolve dilewati dengan benar ("belum
berakhir"), tetapi putaran tetap membuka pasar baru `5rN9…83W2e` — dan
`agent-state.json` hanya melacak pasar terakhir, sehingga pasar `2EDf…`
(55 mUSDC) lepas dari pantauan orkestrator dan tidak pernah di-resolve
otomatis.

**Resolve manual (1 Des ±19.23 WIB):** skrip sekali pakai
`resolve-orphan-2edf.cjs` (pola `resolve-market.cjs`, DEVNET saja; pasar
`yABsQx…`, `5rN9…`, dan `HY6U…` tidak disentuh):

- Harga penentu: Kraken SOLUSD OHLC 1m candle 2026-12-01T11:25:00Z — open
  73,68 / high 73,68 / low 73,61 / close **73,66** → jauh di bawah strike
  $75 → **NO menang** (winningSide=2).
- Tx (finalized, verifikasi on-chain independen via HTTP RPC):
  - resolveMarket(no): `3e8ra6rVyTNgnrzfCr2bNpAHfdYTnHHfr7buS1UVnGnqYH9rsxP55wLLYE5GtHRGq8AhYQD9MTSHUsuqEZLYmGD4`
  - claimLpResiduals: `2hwLrjPBAL9btoQXQ7qo7DK8nb11rBnvFdTZEnoiSAtpKVi9BQ9pDZKpEpxSVR1XCaoE1YtCS4DGPJ3eYFGUj96d`
  - withdrawLiquidity: DILEWATI (simulasi gagal — sama seperti resolusi pasar
    Hari 2 EmQX…: tidak ada nilai LP yang bisa ditarik sesudah residual
    diklaim; seluruh nilai kembali lewat redeemPair)
  - redeemPair(54899999): `r6n5Q7vtAMec86Cbb4zFSYWTYioG9RVLKXqFmuUtZaurWkmGQqGP3vdz6WMoV9F6becEpbocAQLMpPaEABi6SPj`
  - claimWinnings: tidak diperlukan (YES=0, NO=0 sesudah redeemPair).
- **PnL pasar: keluar 55 → kembali 54,899999 = −0,100001 mUSDC** (persis sama
  dengan pasar Hari 2 — kalah gesekan, menang tebakan).
- Saldo wallet sesudahnya (terverifikasi): **0,854916575 SOL ·
  839,999998 mUSDC**. Baris `resolution` ditambahkan ke evidence-log.jsonl;
  dashboard diregenerasi + commit/push `f421475`.

**Perbaikan orkestrator (langkah b2, 1 Des ±19.24 WIB):** bila `lastMarket`
ada, belum `resolved`, dan `now < endTsUnix`, putaran **TIDAK BOLEH** membuka
pasar baru — tulis baris `{"type":"skipped-open", ...}` ke evidence-log.jsonl,
regenerasi dashboard + push, cetak ringkasan, dan akhiri putaran. Putaran
berikutnya (sesudah pasar berakhir) yang me-resolve lalu membuka pasar baru.
Tidak ada ambang/model/klaim yang diubah. Verifikasi: `node --check
agent-hourly.cjs` OK; dry-run logika guard terhadap `agent-state.json` asli
(pasar HY6U… berakhir 20:21:33 WIB) → `skipped-open` dengan benar, dan kasus
uji pasar-sudah-berakhir → lanjut resolve dengan benar.

Perintah menjalankan manual kapan pun:

```bash
cd ~/workspace/pm-amm-agent && node agent-hourly.cjs
```
