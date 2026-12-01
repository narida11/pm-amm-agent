# HARI 3 — Dashboard Publik (1 Des 2026, sore WIB — dimajukan dari 3 Des)

Alasan dimajukan: Junaedi menolak jadwal bertahap tanpa alasan nyata
("Kenapa harus besok", 1 Des 15.51 WIB) dan Hari 2 sudah selesai sore yang sama.
Dashboard adalah langkah Hari 3 di rencana-bangun.md.

## Yang dibangun
- `dashboard/markets.json` — data kedua pasar devnet (PDA, seed, harga, trade koreksi).
- `dashboard/build-dashboard.cjs` — generator statis, tanpa server, tanpa secret
  (devnet saja). Membaca `evidence-log.jsonl` dan menggabungkan bukti per PDA.
- `dashboard/index.html` — hasil generate, terverifikasi berisi kedua PDA pasar
  dan 1 entri bukti siklus (d, σ√T, spot, sumber harga/vol).
  Isi: tabel pasar (nilai wajar vs harga pasar vs trade koreksi + aritmetika bukti
  + tautan tx Solana Explorer devnet), cara hitung nilai wajar, saldo wallet
  sesudah siklus Hari 2 (0,9414 SOL · 890,1 mUSDC), dan batasan jujur
  (clamp seed [100,9900] bps, resolusi terpusat, program belum audit).
- Rebuild: `node dashboard/build-dashboard.cjs` (teruji jalan, 3.952 byte output).

## Belum: publikasi
`index.html` masih lokal di VM. Publikasi (mis. GitHub Pages) belum dilakukan —
perlu keputusan Junaedi / repo publik untuk hosting. Bukan penghalang submission
(produk + repo tetap bisa dikirim 5 Des).

## Keputusan yang menunggu Junaedi: horizon siklus berikutnya
Dihitung ulang dari angka siklus Hari 2 yang sama (spot $73,21, σ 63,5%, strike $75):
- 1 jam (saat ini): nilai wajar **0,02% (2 bps)** — di luar rentang seed, harus clamp.
- **24 jam: nilai wajar 23,36% (2.336 bps)** — masuk rentang seed [100,9900],
  pasar jauh lebih hidup, expiry masih dalam jendela demo.
- Alternatif 1 jam strike rapat $74: **5,67% (567 bps)** — juga masuk rentang,
  tapi expiry 1 jam membuat pasar cepat kedaluwarsa.
Rekomendasi Atlas: **24 jam** untuk siklus berikutnya (lebih hidup + satu pasar
bisa jadi bahan demo seharian, termasuk menuju NFP 4 Des 20.30 WIB).
Perubahan ini hanya mengubah parameter T di `agent-cycle.cjs` (3600 → 86400);
tidak mengubah model, wallet, atau program.
