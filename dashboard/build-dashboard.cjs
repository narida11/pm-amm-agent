// build-dashboard.cjs — generate static public dashboard from markets.json +
// evidence-log.jsonl. No server, no secrets: devnet only, public data only.
// Usage: node dashboard/build-dashboard.cjs  → writes dashboard/index.html
"use strict";
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const data = JSON.parse(fs.readFileSync(path.join(dir, "markets.json"), "utf8"));

// Evidence log lines (one JSON per agent cycle) — merged by market PDA.
const evPath = path.join(dir, "..", "evidence-log.jsonl");
const evidenceByPda = {};
if (fs.existsSync(evPath)) {
  for (const line of fs.readFileSync(evPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const e = JSON.parse(t);
      if (e.marketPda) evidenceByPda[e.marketPda] = e;
    } catch (_) { /* skip malformed line */ }
  }
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const explorer = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const marketLink = (pda) => `https://explorer.solana.com/address/${pda}?cluster=devnet`;

const rows = data.markets.map((m) => {
  const ev = evidenceByPda[m.pda] || null;
  const fv = m.fairValuePct == null ? "— (not computed on Day 1)" : `${m.fairValuePct.toFixed(3)}%`;
  const txCell = m.txs.length
    ? m.txs.map((t) => `<a href="${explorer(t)}">${esc(t.slice(0, 8))}…${esc(t.slice(-4))}</a>`).join("<br>")
    : "—";
  const evCell = ev
    ? `d = ${ev.d.toFixed(4)} · σ√T = ${(ev.sigma * Math.sqrt(ev.T_years)).toFixed(6)} · spot $${ev.spot} (source: ${esc(ev.priceSource)}) · vol ${esc(ev.volSource)} (${ev.volSamples} daily closes)`
    : "—";
  return `<tr>
    <td><a href="${marketLink(m.pda)}">${esc(m.pda)}</a><br><small>${esc(m.name)}</small></td>
    <td>${m.seedUsdc} mUSDC<br><small>seed ${m.seedPriceBps} bps${m.seedClamped ? " (clamped to program minimum)" : ""}</small></td>
    <td>${fv}</td>
    <td>${m.marketPriceBeforePct.toFixed(2)}% → ${m.marketPriceAfterPct.toFixed(2)}%</td>
    <td>${esc(m.correctionTrade)}</td>
    <td><small>${evCell}</small></td>
    <td><small>${txCell}</small></td>
  </tr>`;
}).join("\n");

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agen Bukti pm-AMM — Evidence Dashboard (devnet)</title>
<style>body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;line-height:1.5}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:.5rem;text-align:left;vertical-align:top}
th{background:#f2f2f2}.warn{background:#fff8e1;border:1px solid #e6c200;padding:1rem}</style>
</head><body>
<h1>Agen Bukti pm-AMM — Evidence Dashboard</h1>
<p>Autonomous agent that creates prediction markets on pm-AMM PREDICT at its computed
fair value, trades against market prices that deviate from it, and publishes every
reason here. <strong>Devnet only — test money, no real funds.</strong></p>
<p>Program: <code>${esc(data.programId)}</code> · Agent wallet:
<code>${esc(data.wallet)}</code> · Network: ${esc(data.network)}</p>
<p>Wallet after Day 2 cycle: <strong>${data.walletAfterDay2.sol} SOL · ${data.walletAfterDay2.mUsdc} mUSDC</strong>
(started Day 2 at 0.9707 SOL · 945.05 mUSDC; out: 50 seed + 5 correction swap + fees/rent).</p>
<h2>Markets</h2>
<table><tr><th>Market (PDA)</th><th>Seed</th><th>Fair value YES</th><th>Market price</th>
<th>Correction trade</th><th>Evidence (arithmetic)</th><th>Transactions</th></tr>
${rows}</table>
<h2>How fair value is computed</h2>
<p>For a binary market “price &gt; strike K at time T”: P(YES) = Φ(d),
d = ln(S/K) / (σ·√T), with S = live spot, σ = realised annualised volatility from
30 daily closes, T = time to expiry. Same Gaussian no-drift assumption as pm-AMM.
Sources (no keys): spot Binance → CoinGecko → Kraken → Coinbase;
vol Binance klines → Kraken OHLC → Coinbase candles → CoinGecko chart.</p>
<div class="warn"><strong>Honest limits.</strong> (1) pm-AMM only accepts seed prices in
[100, 9900] bps — a fair value below 100 bps opens at the boundary and the agent
trades the remainder. (2) A 1-hour horizon with $5 strikes makes fair value almost
always extreme (≈0% or ≈100%); a 24-hour horizon is under consideration for livelier
markets. (3) Market resolution is still centralised and the program is unaudited —
mainnet, when it comes, will be small by design.</div>
<p><small>Generated from <code>evidence-log.jsonl</code> + <code>dashboard/markets.json</code>.
Rebuild: <code>node dashboard/build-dashboard.cjs</code>. Hackathon: Solana Foundation
“Perps and Prediction Markets”, Concept A — Agen Bukti pm-AMM. Submission closes
5 Dec 21:00 UTC.</small></p>
</body></html>
`;

const out = path.join(dir, "index.html");
fs.writeFileSync(out, html);
console.log(`OK dashboard written: ${out} (${html.length} bytes, ${data.markets.length} markets, ${Object.keys(evidenceByPda).length} evidence entries merged)`);
