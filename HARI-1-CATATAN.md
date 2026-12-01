# Hackathon Solana pm-AMM — Catatan Fondasi Hari 1 (1 Des 2026, ~06.45 WIB)

Jendela bangun: 1–5 Des 2026. Submission tutup 5 Des 21:00 UTC = 6 Des 04:00 WIB.
Konsep: A — Agen Bukti pm-AMM (dipilih Junaedi 29 Nov 21.59 WIB).
Rencana lengkap: `~/workspace/goals/hackathon-solana-perps-prediction-markets-agen-bukti-pm-amm/files/rencana-bangun.md`

## Yang terverifikasi pagi ini (kit resmi dibaca langsung, 1 Des 06.41 WIB)
- Kit: https://predict-pm-amm.dev/hackathon.md — masih live, isi sama dengan rencana.
- Program ID: `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (devnet & mainnet).
- mUSDC devnet: `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` (6 desimal).
- RPC devnet: `https://api.devnet.solana.com` (rate-limited; rencana pakai OrbitFlare gratis).
- Faucet: `POST https://pm-amm-devnet.vercel.app/api/faucet` → 1.000 mUSDC + 0,2 SOL, limit 1 klaim/wallet/jam.
- SDK: `npm i @pm-amm/sdk @solana/web3.js @anchor-lang/core @solana/spl-token`.
- Gotcha penting: `@anchor-lang/core` CommonJS → pakai `require()` (.cjs), bukan ESM; `send.*` pakai satuan human USDC kecuali `send.swap`/`redeemPair` (raw 6 desimal); quote wajib lewat `pm-amm-helpers.ts` (bukan `estimateSwapOutput`) supaya tidak kena `SlippageExceeded (6007)`; pasar ≥300 detik; resolusi manual oleh pembuat pasar (tanpa oracle).
- Submission: aplikasi yang bisa dibuka & dipakai siapa pun (URL devnet + burner wallet supaya juri bisa trade sekali ketuk) + repo. Video demo hanya bonus.

## Yang sudah dikerjakan di `~/workspace/pm-amm-agent/`
- Quickstart resmi diunduh (`index.cjs` + `package.json`).
- `npm install` OK — 81 package terpasang.
- Devnet wallet dibuat: `devnet-wallet.json`, pubkey `FkYLmaHxfmRVtrJWDgZAcr1X4EWASWWMB2q568QMvNUX`.
  DEVNET SAJA — jangan pernah dipakai ulang di mainnet.
- **TERBLOKIR: klaim faucet GAGAL `403 policy_denied`** — dicoba dua kali (fetch Node di quickstart + curl langsung), sama-sama 403. Lingkungan persiapan ini mencatat pembatasan egress (`read_only_preparation`), jadi kemungkinan besar penolakan datang dari sisi lingkungan, bukan dari faucetnya.

## Langkah berikut (untuk agen utama / sesi live)
1. Coba lagi klaim faucet dari lingkungan normal (atau lewat tombol `$FAUCET_mUSDC` di https://pm-amm-devnet.vercel.app sesudah connect wallet devnet di browser). Fallback SOL: `solana airdrop 1 <pubkey> --url devnet` atau https://faucet.solana.com.
2. Jalankan `node index.cjs` sampai pasar devnet pertama terbentuk + beli YES (bukti ujung-ke-ujung).
3. Klaim RPC gratis OrbitFlare, scaffold repo agen, integrasi SDK (baca pasar, createMarket, swap, LP, claim).
4. Rabu 3 Des: dashboard publik; Kamis 4 Des: mainnet kecil + pasar NFP 20.30 WIB; Jumat 5 Des: poles & kirim.

## Yang hanya bisa dilakukan Junaedi
1. **Daftar** di https://hackathons.solana.com/hackathons/perps-and-prediction-markets (Google/wallet), lalu kabari Atlas. Pengingat sudah dikirim 30 Nov 13.26 WIB; sampai pagi ini belum ada kabar sudah daftar.
2. Dana mainnet kecil (±0,05 SOL + USDC $25–50) — baru perlu ±4 Des, keputusan tetap di tangannya.

## Sore 1 Des (±15.50 WIB) — faucet tuntas + pasar pertama JADI
- Junaedi daftar hackathon: status Registered terverifikasi (akun junetvalve, 1.056 pendaftar).
- Klaim faucet mUSDC: BERHASIL — tx 58wMfEChgVuyFJNzYGPtYqeBTbUumqA5ff38zYyCHnupQzZtqYCoeEZfDpjUsvtGLioKAZeghNSc36mncpskrxBr finalized; saldo 1.000 mUSDC. (Skrip sempat dilaporkan gagal hanya karena konfirmasi websocket timeout.)
- SOL devnet: faucet pm-AMM tidak mengirim SOL; RPC airdrop ditutup ("RPC faucet is closed"); faucet.solana.com menolak agen AI (Turnstile). Junaedi klaim SENDIRI dari HP-nya: 1 SOL masuk, terverifikasi on-chain (saldo 1.000.000.000 lamports).
- GOTCHA VM: websocket RPC (WSS) rusak di VM ini (EPROTO wrong version number) — semua confirmTransaction websocket gagal/timeout walau tx sebenarnya landed. Solusi: `run-market.cjs` mem-patch confirmTransaction jadi polling getSignatureStatuses via HTTP. Pakai pola ini untuk semua langkah SDK berikutnya.
- PASAR PERTAMA: `node run-market.cjs` sukses ujung-ke-ujung — createMarket yABsQxCMnPMQ3j9ssut1S1WsaRfGPkk5JGvMsWxkqzG (id 243151786707782), seed 50 mUSDC, harga YES awal 50,00%; swap beli YES 5 mUSDC (minOut 9.416.969) → harga YES 53,03%. Durasi pasar 1 jam.
