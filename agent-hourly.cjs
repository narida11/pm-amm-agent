// Muat .env lokal (RPC_URL Helius dsb.) bila ada — tanpa dependensi dotenv.
// Berkas .env tidak ikut ter-commit (ada di .gitignore dan tidak masuk daftar git add).
try { const _fs = require("node:fs"), _p = require("node:path");
  for (const _line of _fs.readFileSync(_p.join(__dirname, ".env"), "utf8").split("\n")) {
    const _m = _line.match(/^\s*([A-Z_]+)\s*=\s*(.+?)\s*$/); if (_m && !process.env[_m[1]]) process.env[_m[1]] = _m[2];
  } } catch {}

// agent-hourly.cjs — ORKESTRATOR putaran jam-jaman agen "Agen Bukti" pm-AMM (devnet).
//
// Satu perintah = satu putaran lengkap:
//   a. baca agent-state.json (pasar putaran sebelumnya)
//   b. bila pasar sebelumnya sudah lewat endTs & belum resolved:
//      tentukan harga SOL penentu dari Kraken OHLC 1m pada menit endTs,
//      resolve + klaim (residual LP -> withdraw -> redeemPair -> claimWinnings),
//      tulis baris "resolution" ke evidence-log.jsonl
//   b2. bila pasar sebelumnya BELUM berakhir: JANGAN buka pasar baru pada putaran
//      ini — tulis baris "skipped-open" dan akhiri putaran (perbaikan 1 Des 19.2x:
//      run 18:21 membuka pasar baru sebelum pasar 18:25 berakhir sehingga pasar
//      18:25 menjadi yatim dan harus di-resolve manual)
//   c. bila saldo mUSDC < 120: klaim faucet pm-AMM (mUSDC saja);
//      bila sesudah itu saldo < 55: tulis baris "skipped" dan akhiri tanpa pasar baru
//   d. jalankan siklus baru sebagai child process: node agent-cycle.cjs
//      (pasar 1 jam, seed 50 mUSDC, swap koreksi maks 5 mUSDC)
//   e. perbarui agent-state.json dengan pasar baru
//   f. regenerasi dashboard (build-dashboard.cjs -> dashboard.html -> index.html),
//      commit + push ke repo GitHub (kegagalan push tidak menggagalkan putaran)
//   g. cetak ringkasan satu blok di stdout
//
// DEVNET SAJA. Pasar Hari 1 yABsQx... TIDAK PERNAH di-resolve/diutak-atik di sini —
// orkestrator hanya menyelesaikan pasar yang tercatat di agent-state.json, dan pasar
// itu selalu pasar jam-jaman buatan agent-cycle.cjs sendiri.
// Konfirmasi transaksi via polling HTTP (websocket RPC VM rusak — patch yang sama
// persis dengan run-market.cjs).
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
process.chdir(__dirname);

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

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const STATE_FILE = path.join(__dirname, "agent-state.json");
const EVIDENCE_FILE = path.join(__dirname, "evidence-log.jsonl");
const FAUCET_THRESHOLD = 120; // klaim faucet bila saldo mUSDC di bawah ini
const MIN_CYCLE_BALANCE = 55; // satu siklus butuh seed 50 + koreksi maks 5
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- util ----------

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (s && typeof s === "object") return s;
  } catch {}
  return { lastMarket: null };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

function readEvidence() {
  try {
    return fs
      .readFileSync(EVIDENCE_FILE, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function appendEvidence(entry) {
  fs.appendFileSync(EVIDENCE_FILE, JSON.stringify(entry) + "\n");
}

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

async function tokUi(conn, mint, owner) {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    return Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  } catch {
    return 0;
  }
}

async function usdcBalance(conn, owner) {
  return tokUi(conn, USDC_MINT, owner);
}

// ---------- harga penentu (Kraken OHLC 1m) ----------

// Harga tutup candle 1 menit Kraken SOLUSD pada menit endTsUnix.
// Bila candle menit persis tidak ada, pakai candle 1m terdekat SESUDAHNYA (dicatat).
async function settlingPrice(endTsUnix) {
  const targetMinute = Math.floor(endTsUnix / 60) * 60;
  const since = targetMinute - 120;
  const j = await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=SOLUSD&interval=1&since=${since}`);
  if (j.error && j.error.length) throw new Error("kraken: " + j.error.join(","));
  const rows = (j.result && j.result.SOLUSD) || [];
  if (!rows.length) throw new Error("kraken OHLC kosong");
  const candles = rows
    .map((r) => ({ t: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) }))
    .sort((a, b) => a.t - b.t);
  let candle = candles.find((c) => c.t === targetMinute);
  let exact = true;
  if (!candle) {
    candle = candles.find((c) => c.t > targetMinute);
    exact = false;
  }
  if (!candle) throw new Error(`candle Kraken untuk menit ${new Date(targetMinute * 1000).toISOString()} tidak ditemukan`);
  return { price: candle.close, candle, exact };
}

// ---------- resolve + klaim (generalisasi pola resolve-market.cjs) ----------

async function snapshotMarket(conn, client, marketPk, owner) {
  const m = await client.fetchMarket(marketPk);
  const lp = await client.fetchLpPosition(marketPk, owner);
  return {
    market: m,
    sol: (await conn.getBalance(owner)) / LAMPORTS_PER_SOL,
    mUsdc: await usdcBalance(conn, owner),
    yes: await tokUi(conn, m.yesMint, owner),
    no: await tokUi(conn, m.noMint, owner),
    lpShares: lp ? lp.shares : null,
    resolved: m.resolved,
    winningSide: m.winningSide,
  };
}

async function step(label, fn) {
  try {
    const sig = await fn();
    console.log(`OK   ${label}: ${sig}`);
    return { label, ok: true, signature: sig };
  } catch (e) {
    console.log(`SKIP ${label}: ${e.message.split("\n")[0]}`);
    return { label, ok: false, error: e.message.split("\n")[0] };
  }
}

async function resolveAndClaim(conn, client, kp, lastMarket, evidence) {
  const marketPk = new PublicKey(lastMarket.pda);
  const strike = lastMarket.strike;

  const sp = await settlingPrice(lastMarket.endTsUnix);
  const outcome = sp.price > strike ? "yes" : "no";
  const closenessPct = (Math.abs(sp.price - strike) / strike) * 100;
  const candleIso = new Date(sp.candle.t * 1000).toISOString();
  const detail =
    `Kraken SOLUSD OHLC 1m candle ${candleIso}: open ${sp.candle.open}, high ${sp.candle.high}, ` +
    `low ${sp.candle.low}, close ${sp.candle.close}` +
    (sp.exact ? "" : ` (candle menit persis endTs tidak ada — dipakai candle terdekat sesudahnya)`) +
    (closenessPct < 0.1 ? ` — PERHATIAN: harga penentu hanya ${closenessPct.toFixed(3)}% dari strike` : "");
  console.log(`harga penentu: SOL $${sp.price} pada ${candleIso} vs strike $${strike} → outcome ${outcome.toUpperCase()}`);

  const before = await snapshotMarket(conn, client, marketPk, kp.publicKey);
  const results = [];
  const signatures = {};

  if (!before.resolved) {
    const r = await step(`resolveMarket(${outcome})`, () => client.send.resolveMarket(marketPk, outcome));
    results.push(r);
    if (r.ok) signatures.resolve = r.signature;
    if (!r.ok) throw new Error("resolveMarket gagal: " + r.error);
  } else {
    console.log("pasar sudah resolved on-chain, lanjut klaim");
  }

  const r2 = await step("claimLpResiduals", () => client.send.claimLpResiduals(marketPk));
  results.push(r2);
  if (r2.ok) signatures.claimLpResiduals = r2.signature;

  const lp = await client.fetchLpPosition(marketPk, kp.publicKey);
  if (lp && !lp.shares.isZero()) {
    const r3 = await step("withdrawLiquidity(all shares)", () => client.send.withdrawLiquidity(marketPk, lp.shares));
    results.push(r3);
    if (r3.ok) signatures.withdrawLiquidity = r3.signature;
  } else {
    console.log("tidak ada LP shares untuk ditarik");
  }

  const mid = await snapshotMarket(conn, client, marketPk, kp.publicKey);
  const pairRaw = Math.min(Math.round(mid.yes * 1e6), Math.round(mid.no * 1e6));
  if (pairRaw > 0) {
    const r4 = await step(`redeemPair(${pairRaw})`, () => client.send.redeemPair(marketPk, pairRaw));
    results.push(r4);
    if (r4.ok) signatures.redeemPair = r4.signature;
  } else {
    console.log("tidak ada pasangan YES+NO untuk redeemPair");
  }

  const pre = await snapshotMarket(conn, client, marketPk, kp.publicKey);
  const winBal = outcome === "yes" ? pre.yes : pre.no;
  if (winBal > 0) {
    const r5 = await step("claimWinnings", () => client.send.claimWinnings(marketPk));
    results.push(r5);
    if (r5.ok) signatures.claimWinnings = r5.signature;
  } else {
    console.log("tidak ada sisa token sisi menang untuk claimWinnings");
  }

  const after = await snapshotMarket(conn, client, marketPk, kp.publicKey);

  // PnL: outlay dari baris bukti siklus pasar ini; recovered = kenaikan mUSDC putaran ini.
  const cyc = evidence.find((e) => e.marketPda === lastMarket.pda && e.type !== "resolution");
  const outlay = cyc ? (cyc.depositUsdc || 0) + (cyc.trade ? cyc.trade.amountUsdc || 0 : 0) : null;
  const recovered = after.mUsdc - before.mUsdc;
  const pnl = outlay != null ? recovered - outlay : null;

  const entry = {
    type: "resolution",
    ts: new Date().toISOString(),
    marketPda: lastMarket.pda,
    marketName: cyc ? cyc.marketName : null,
    outcome,
    winningSide: outcome === "yes" ? 1 : 2,
    strike,
    settlingPrice: sp.price,
    settlingPriceDetail: detail,
    priceSource: "kraken-ohlc-1m",
    balanceBefore: { sol: before.sol, mUsdc: before.mUsdc },
    balanceAfter: { sol: after.sol, mUsdc: after.mUsdc },
    recoveredMUsdc: recovered,
    outlayMUsdc: outlay,
    pnlMUsdc: pnl,
    solFeeThisRun: before.sol - after.sol,
    signatures,
    network: "devnet",
  };
  appendEvidence(entry);
  return { outcome, settlingPrice: sp.price, pnl, recovered, outlay, balanceAfter: after };
}

// ---------- dashboard + git ----------

function rebuildDashboardAndPush(roundLabel) {
  try {
    const out = execFileSync("node", ["build-dashboard.cjs"], { cwd: __dirname, encoding: "utf8", timeout: 180000 });
    console.log(out.trim().split("\n").slice(-3).join("\n"));
  } catch (e) {
    console.log("dashboard: build-dashboard.cjs GAGAL —", (e.stdout || "") + (e.message.split("\n")[0]));
    return "build gagal";
  }
  try {
    fs.copyFileSync(path.join(__dirname, "dashboard.html"), path.join(__dirname, "index.html"));
  } catch (e) {
    console.log("dashboard: salin index.html GAGAL —", e.message);
    return "salin gagal";
  }
  try {
    execFileSync(
      "git",
      ["add", "agent-hourly.cjs", "agent-state.json", "evidence-log.jsonl", "dashboard.html", "index.html", "HARI-3-CATATAN.md"],
      { cwd: __dirname, stdio: "pipe" }
    );
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: __dirname, encoding: "utf8" });
    if (!status.trim()) {
      console.log("git: tidak ada perubahan untuk di-commit");
      return "tidak ada perubahan";
    }
    execFileSync("git", ["commit", "-m", `Agen pm-AMM putaran jam-jaman ${roundLabel}`], { cwd: __dirname, stdio: "pipe" });
    execFileSync("git", ["push"], { cwd: __dirname, stdio: "pipe", timeout: 120000 });
    console.log("git: commit + push OK");
    return "push OK";
  } catch (e) {
    console.log("git: commit/push GAGAL (putaran tetap sah) —", e.message.split("\n")[0]);
    return "push gagal: " + e.message.split("\n")[0];
  }
}

// ---------- main ----------

async function main() {
  const startedAt = new Date();
  const roundLabel = startedAt.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });
  console.log(`=== PUTARAN JAM-JAMAN AGEN pm-AMM (devnet) — ${roundLabel} WIB ===`);

  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("./devnet-wallet.json", "utf8"))));
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  console.log(`wallet: ${kp.publicKey.toBase58()}`);

  const state = loadState();
  const evidence = readEvidence();
  let resolutionSummary = null;

  // --- (b) resolve pasar putaran sebelumnya ---
  if (state.lastMarket && !state.lastMarket.resolved) {
    const nowUnix = Math.floor(Date.now() / 1000);
    if (nowUnix >= state.lastMarket.endTsUnix) {
      console.log(`--- resolve pasar sebelumnya: ${state.lastMarket.pda} (strike $${state.lastMarket.strike}, endTs ${new Date(state.lastMarket.endTsUnix * 1000).toISOString()}) ---`);
      resolutionSummary = await resolveAndClaim(conn, client, kp, state.lastMarket, evidence);
      state.lastMarket.resolved = true;
      state.lastMarket.resolution = {
        outcome: resolutionSummary.outcome,
        settlingPrice: resolutionSummary.settlingPrice,
        pnlMUsdc: resolutionSummary.pnl,
        resolvedAt: new Date().toISOString(),
      };
      saveState(state);
      console.log(`resolve selesai: outcome ${resolutionSummary.outcome.toUpperCase()}, PnL ${resolutionSummary.pnl != null ? resolutionSummary.pnl.toFixed(6) : "?"} mUSDC`);
    } else {
      console.log(`pasar sebelumnya ${state.lastMarket.pda} belum berakhir (endTs ${new Date(state.lastMarket.endTsUnix * 1000).toISOString()}) — tidak di-resolve`);
    }
  } else if (state.lastMarket && state.lastMarket.resolved) {
    console.log("pasar sebelumnya sudah resolved — lewati langkah resolve");
  } else {
    console.log("belum ada pasar sebelumnya di agent-state.json — lewati langkah resolve");
  }

  // --- (b2) JANGAN buka pasar baru bila pasar sebelumnya belum berakhir ---
  // Perbaikan 1 Des 19.24 WIB: run 18:21 membuka pasar baru sebelum pasar 18:25
  // berakhir, sehingga pasar 18:25 lepas dari pantauan state (menjadi pasar yatim
  // yang harus di-resolve manual). Bila pasar terakhir belum berakhir, putaran ini
  // hanya menunggu: lewati pembukaan pasar, dan biarkan putaran berikutnya
  // (sesudah pasar berakhir) yang me-resolve lalu membuka pasar baru.
  if (state.lastMarket && !state.lastMarket.resolved) {
    const nowUnix = Math.floor(Date.now() / 1000);
    if (nowUnix < state.lastMarket.endTsUnix) {
      const reason = `skipped-open: last market not ended (${state.lastMarket.pda}, endTs ${new Date(state.lastMarket.endTsUnix * 1000).toISOString()}) — pasar baru tidak dibuka pada putaran ini`;
      console.log(reason);
      appendEvidence({
        type: "skipped-open",
        ts: new Date().toISOString(),
        reason,
        marketPda: state.lastMarket.pda,
        endTsUnix: state.lastMarket.endTsUnix,
        network: "devnet",
      });
      const dashStatus = rebuildDashboardAndPush(roundLabel);
      const solFinal = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
      const usdcFinal = await usdcBalance(conn, kp.publicKey);
      console.log("=== RINGKASAN PUTARAN ===");
      console.log("resolve sebelumnya : tidak ada (pasar belum berakhir)");
      console.log("pasar baru         : TIDAK DIBUKA (pasar sebelumnya belum berakhir)");
      console.log(`saldo akhir        : ${solFinal.toFixed(4)} SOL · ${usdcFinal} mUSDC`);
      console.log(`dashboard          : ${dashStatus}`);
      return;
    }
  }

  // --- (c) cek saldo + faucet bila perlu ---
  let balance = await usdcBalance(conn, kp.publicKey);
  console.log(`saldo mUSDC: ${balance}`);
  if (balance < FAUCET_THRESHOLD) {
    console.log(`saldo < ${FAUCET_THRESHOLD} — klaim faucet pm-AMM...`);
    try {
      const res = await fetch(FAUCET_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
      });
      const body = await res.json().catch(() => ({}));
      console.log(`faucet: HTTP ${res.status} ${body.signature ? "sig " + body.signature : JSON.stringify(body).slice(0, 200)}`);
      await sleep(6000);
    } catch (e) {
      console.log("faucet: klaim gagal —", e.message);
    }
    balance = await usdcBalance(conn, kp.publicKey);
    console.log(`saldo mUSDC sesudah klaim: ${balance}`);
  }

  if (balance < MIN_CYCLE_BALANCE) {
    appendEvidence({
      type: "skipped",
      ts: new Date().toISOString(),
      reason: `saldo mUSDC ${balance} < ${MIN_CYCLE_BALANCE} sesudah upaya klaim faucet — pasar baru tidak dibuat`,
      balanceMUsdc: balance,
      network: "devnet",
    });
    console.log(`SKIPPED: saldo ${balance} mUSDC tidak cukup untuk satu siklus (butuh ≥ ${MIN_CYCLE_BALANCE}) — putaran berakhir tanpa pasar baru.`);
    const dashStatus = rebuildDashboardAndPush(roundLabel);
    const solFinal = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
    console.log("=== RINGKASAN PUTARAN ===");
    if (resolutionSummary) {
      console.log(`resolve sebelumnya : ${resolutionSummary.outcome.toUpperCase()} @ $${resolutionSummary.settlingPrice} — PnL ${resolutionSummary.pnl != null ? resolutionSummary.pnl.toFixed(6) : "?"} mUSDC`);
    } else {
      console.log("resolve sebelumnya : tidak ada");
    }
    console.log("pasar baru         : TIDAK DIBUAT (saldo tidak cukup)");
    console.log(`saldo akhir        : ${solFinal.toFixed(4)} SOL · ${balance} mUSDC`);
    console.log(`dashboard          : ${dashStatus}`);
    return;
  }

  // --- (d) siklus baru via child process ---
  console.log("--- menjalankan siklus baru: node agent-cycle.cjs ---");
  let cycleOk = true;
  try {
    const out = execFileSync("node", ["agent-cycle.cjs"], { cwd: __dirname, encoding: "utf8", timeout: 600000 });
    console.log(out.trim());
  } catch (e) {
    cycleOk = false;
    if (e.stdout) console.log(e.stdout.trim());
    console.error("agent-cycle.cjs GAGAL:", (e.stderr || e.message).split("\n").slice(0, 5).join("\n"));
  }

  // --- (e) perbarui state dari baris bukti siklus terbaru ---
  let newMarketSummary = null;
  if (cycleOk) {
    const ev2 = readEvidence();
    const cyc = [...ev2].reverse().find((e) => e.marketPda && e.type !== "resolution" && e.type !== "skipped");
    if (cyc) {
      const m = await client.fetchMarket(new PublicKey(cyc.marketPda));
      const endTsUnix = m.endTs.toNumber();
      state.lastMarket = {
        pda: cyc.marketPda,
        strike: cyc.strike,
        endTsUnix,
        resolved: false,
      };
      saveState(state);
      newMarketSummary = {
        pda: cyc.marketPda,
        strike: cyc.strike,
        fairValue: cyc.fairValue,
        marketPrice: cyc.marketPriceAfterTrade != null ? cyc.marketPriceAfterTrade : cyc.marketPrice,
        endTsUnix,
      };
      console.log(`state diperbarui: pasar baru ${cyc.marketPda}, strike $${cyc.strike}, endTs ${new Date(endTsUnix * 1000).toISOString()}`);
    } else {
      console.error("PERINGATAN: siklus selesai tapi tidak ada baris bukti pasar baru di evidence-log.jsonl — state tidak diperbarui");
    }
  }

  // --- (f) dashboard + push ---
  const dashStatus = rebuildDashboardAndPush(roundLabel);

  // --- (g) ringkasan ---
  const solFinal = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
  const usdcFinal = await usdcBalance(conn, kp.publicKey);
  console.log("=== RINGKASAN PUTARAN ===");
  if (resolutionSummary) {
    console.log(`resolve sebelumnya : ${resolutionSummary.outcome.toUpperCase()} @ $${resolutionSummary.settlingPrice} — recovered ${resolutionSummary.recovered.toFixed(6)} mUSDC, PnL ${resolutionSummary.pnl != null ? resolutionSummary.pnl.toFixed(6) : "?"} mUSDC`);
  } else {
    console.log("resolve sebelumnya : tidak ada");
  }
  if (newMarketSummary) {
    console.log(`pasar baru         : ${newMarketSummary.pda}`);
    console.log(`  strike $${newMarketSummary.strike} · nilai wajar YES ${(newMarketSummary.fairValue * 100).toFixed(3)}% · harga pasar ${(newMarketSummary.marketPrice * 100).toFixed(2)}% · berakhir ${new Date(newMarketSummary.endTsUnix * 1000).toISOString()}`);
  } else {
    console.log("pasar baru         : GAGAL dibuat (lihat log agent-cycle di atas)");
  }
  console.log(`saldo akhir        : ${solFinal.toFixed(4)} SOL · ${usdcFinal} mUSDC`);
  console.log(`dashboard          : ${dashStatus}`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (e.signature) console.error("signature:", e.signature);
  process.exit(1);
});
