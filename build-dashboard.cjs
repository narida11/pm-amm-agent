// build-dashboard.cjs — generate the public dashboard (dashboard.html) for the
// "Agen Bukti" (Evidence Agent) pm-AMM project.
//
// Read-only: fetches every agent market on Solana DEVNET (HTTP JSON-RPC via the
// pm-AMM SDK's fetchMarket — no websocket, no transactions), computes the YES
// price from on-chain reserves, merges the agent's evidence log
// (evidence-log.jsonl), reads the agent wallet balance, and renders ONE
// self-contained HTML file (inline CSS, system fonts only).
//
// Usage: node build-dashboard.cjs   → writes ./dashboard.html
"use strict";
const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient, decodeName } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves } = require("@pm-amm/sdk/math");

const DIR = __dirname;
const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const APP_URL = "https://pm-amm-devnet.vercel.app";

// Agent markets known a priori (created Day 1 & Day 2). Any additional
// marketPda found in evidence-log.jsonl is merged in automatically.
const KNOWN_MARKETS = [
  "yABsQxCMnPMQ3j9ssut1S1WsaRfGPkk5JGvMsWxkqzG", // Day 1 quickstart
  "EmQXr2pyNwKQfkjkcuAc6EwUFCCyAwcCXZuQ8Jzp6mD7", // Day 2 fair-value cycle
];

// Context that only exists off-chain (Day 1 predates the evidence log).
// Day 1 ran the official quickstart: seed 50 mUSDC at 50%, then buy YES 5 mUSDC.
const OFFCHAIN_NOTES = {
  yABsQxCMnPMQ3j9ssut1S1WsaRfGPkk5JGvMsWxkqzG: {
    kind: "Day 1 — quickstart end-to-end proof",
    action: "Created the market with a 50 mUSDC seed at 50% YES, then bought YES with 5 mUSDC.",
    reason:
      "Day 1 goal was proving the full create → trade flow on devnet. No fair-value model yet (the model arrived on Day 2), so the seed used the neutral 50% price. The YES price moved 50.00% → 53.03% after the buy.",
    fairValue: null,
  },
};

// YES price from reserves — same logic as run-market.cjs marketState():
// stored reserves date from lastAccrualTs, so rescale them to now via L_eff.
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

const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pct = (v, digits = 2) => (v == null || Number.isNaN(v) ? "—" : (v * 100).toFixed(digits) + "%");
const fmtTs = (sec) =>
  new Date(sec * 1000).toLocaleString("en-GB", { timeZone: "Asia/Jakarta", hour12: false }) + " WIB";
const explorerAddr = (pda) => `https://explorer.solana.com/address/${pda}?cluster=devnet`;

function loadEvidence() {
  const byPda = {};
  const resolutions = {};
  const p = path.join(DIR, "evidence-log.jsonl");
  if (!fs.existsSync(p)) return { evidence: byPda, resolutions };
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const e = JSON.parse(t);
      if (!e.marketPda) continue;
      if (e.type === "resolution") resolutions[e.marketPda] = e;
      // Hanya baris bukti siklus pasar (ada fairValue/spot) yang jadi evidence.
      // Baris non-pasar seperti "skipped-open" membawa marketPda yang sama dengan
      // pasar terakhir tapi tanpa field bukti — bila disimpan di sini ia menimpa
      // bukti asli dan render (ev.sigma.toFixed) crash. Abaikan baris semacam itu.
      else if (e.fairValue != null || e.spot != null) byPda[e.marketPda] = e;
    } catch (_) {
      /* skip malformed line */
    }
  }
  return { evidence: byPda, resolutions };
}

async function main() {
  const { evidence: evidenceByPda, resolutions: resolutionByPda } = loadEvidence();
  const pdas = [...new Set([...KNOWN_MARKETS, ...Object.keys(evidenceByPda)])];

  const conn = new Connection(RPC, "confirmed");
  const kp = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(path.join(DIR, "devnet-wallet.json"), "utf8")))
  );
  const wallet = kp.publicKey.toBase58();
  // Read-only provider: fetchMarket never signs anything.
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const now = Math.floor(Date.now() / 1000);
  const markets = [];
  for (const pda of pdas) {
    const ev = evidenceByPda[pda] || null;
    const note = OFFCHAIN_NOTES[pda] || null;
    try {
      const m = await client.fetchMarket(new PublicKey(pda));
      const st = marketState(m);
      const endTs = m.endTs.toNumber();
      const startTs = m.startTs.toNumber();
      markets.push({
        pda,
        ok: true,
        name: decodeName(m.name),
        marketId: String(m.marketId),
        price: st.price,
        startTs,
        endTs,
        ended: now >= endTs,
        resolved: Boolean(m.resolved),
        initialPriceBps: Number(m.initialPriceBps),
        evidence: ev,
        resolution: resolutionByPda[pda] || null,
        note,
      });
    } catch (e) {
      markets.push({ pda, ok: false, error: e.message, evidence: ev, resolution: resolutionByPda[pda] || null, note });
    }
  }
  // Newest market first.
  markets.sort((a, b) => (b.startTs || 0) - (a.startTs || 0));

  // Agent wallet balance (live).
  const sol = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
  let mUsdc = null;
  try {
    const ata = getAssociatedTokenAddressSync(USDC_MINT, kp.publicKey);
    mUsdc = Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  } catch (_) {
    mUsdc = null;
  }

  const generatedAt = new Date();
  const generatedWib = generatedAt.toLocaleString("en-GB", { timeZone: "Asia/Jakarta", hour12: false });

  const cards = markets
    .map((mk) => {
      if (!mk.ok) {
        return `<section class="card unreadable">
  <h3>Market ${esc(mk.pda)}</h3>
  <p class="badge">Could not be read on-chain at generation time (${esc(mk.error)}). Shown for completeness — no numbers are invented for unreadable markets.</p>
  <p><a href="${explorerAddr(mk.pda)}">View on Solana Explorer (devnet)</a></p>
</section>`;
      }
      const ev = mk.evidence;
      const fv = ev ? ev.fairValue : mk.note ? mk.note.fairValue : null;
      const diff = fv != null ? mk.price - fv : null;
      const status = mk.resolved ? "Resolved" : mk.ended ? "Ended (awaiting resolution)" : "Live";
      const evBlock = ev
        ? `<div class="evidence">
    <h4>Evidence behind the agent's decision</h4>
    <ul>
      <li>Spot SOL at decision time: <strong>$${esc(ev.spot)}</strong> (source: ${esc(ev.priceSource)})</li>
      <li>Realised volatility σ: <strong>${(ev.sigma * 100).toFixed(2)}% annualised</strong> from ${esc(ev.volSamples)} daily closes (source: ${esc(ev.volSource)})</li>
      <li>d = ln(${esc(ev.spot)}/${esc(ev.strike)}) / (σ·√T) = <strong>${ev.d.toFixed(4)}</strong> → fair value Φ(d) = <strong>${pct(ev.fairValue, 3)}</strong></li>
      <li>Market opened at ${pct(ev.marketPrice, 2)} (seed ${esc(ev.initialPriceBps)} bps${ev.seedClamped ? ", clamped to the program minimum of 100 bps because the fair value of " + esc(ev.fairValueBps) + " bps is below the allowed seed range" : ""})</li>
      <li>Action: ${esc(ev.action)}</li>
      ${ev.trade ? `<li>Correction trade: ${esc(ev.trade.amountUsdc)} mUSDC → ${esc(ev.trade.side.toUpperCase())}; market price after the trade: ${pct(ev.marketPriceAfterTrade, 2)}</li>` : ""}
      <li>Decision logged ${esc(ev.tsWIB)} WIB in <code>evidence-log.jsonl</code></li>
    </ul>
  </div>`
        : mk.note
          ? `<div class="evidence"><h4>What the agent did</h4><p><strong>Action:</strong> ${esc(mk.note.action)}</p><p><strong>Why:</strong> ${esc(mk.note.reason)}</p></div>`
          : "";
      const res = mk.resolution;
      const resBlock = res
        ? `<div class="evidence">
    <h4>Final result — resolved &amp; claimed</h4>
    <ul>
      <li>Outcome: <strong>${esc(String(res.outcome).toUpperCase())} wins</strong> — SOL settled at <strong>$${esc(res.settlingPrice)}</strong> vs strike $${esc(res.strike)} (${esc(res.settlingPriceDetail)})</li>
      <li>Agent put in ${esc(res.outlayMUsdc)} mUSDC (LP seed + correction trade) and recovered <strong>${esc(res.recoveredMUsdc)} mUSDC</strong> → realised PnL <strong>${esc(res.pnlMUsdc)} mUSDC</strong></li>
      <li>Resolution tx: <a href="https://explorer.solana.com/tx/${esc(res.signatures.resolve)}?cluster=devnet">${esc(res.signatures.resolve.slice(0, 12))}…</a> · Claim tx: <a href="https://explorer.solana.com/tx/${esc(res.signatures.redeemPair)}?cluster=devnet">${esc(res.signatures.redeemPair.slice(0, 12))}…</a></li>
    </ul>
  </div>`
        : "";
      return `<section class="card">
  <div class="cardhead">
    <h3>${esc(mk.name)}</h3>
    <span class="status ${mk.ended ? "ended" : "live"}">${esc(status)}</span>
  </div>
  <p class="pda"><a href="${explorerAddr(mk.pda)}">${esc(mk.pda)}</a> · market id ${esc(mk.marketId)}</p>
  <div class="grid">
    <div><span class="label">Market YES price (from on-chain reserves)</span><strong>${pct(mk.price)}</strong></div>
    <div><span class="label">Agent fair value</span><strong>${fv != null ? pct(fv, 3) : "— (no model on Day 1)"}</strong></div>
    <div><span class="label">Difference (market − fair value)</span><strong>${diff != null ? (diff >= 0 ? "+" : "") + (diff * 100).toFixed(2) + " pts" : "—"}</strong></div>
    <div><span class="label">Seed price</span><strong>${(mk.initialPriceBps / 100).toFixed(2)}%</strong></div>
  </div>
  <p class="times">Opened ${fmtTs(mk.startTs)} · Ends ${fmtTs(mk.endTs)}</p>
  ${evBlock}
  ${resBlock}
  <p><a class="trade" href="${APP_URL}" target="_blank" rel="noopener">Trade on the pm-AMM app →</a></p>
</section>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agen Bukti — Autonomous Evidence Agent on pm-AMM (devnet)</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b0e14; color: #e6e9ef; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.55; }
  main { max-width: 880px; margin: 0 auto; padding: 2.2rem 1.1rem 3rem; }
  h1 { font-size: 1.9rem; margin: 0 0 .3rem; }
  h2 { margin-top: 2.4rem; border-bottom: 1px solid #232a38; padding-bottom: .35rem; }
  .tagline { color: #9fb0c9; font-size: 1.05rem; margin-top: 0; }
  .meta { color: #7c8aa0; font-size: .88rem; }
  a { color: #6cb2ff; }
  code { background: #161c28; padding: .1em .35em; border-radius: 4px; font-size: .86em; word-break: break-all; }
  .card { background: #121722; border: 1px solid #232a38; border-radius: 12px; padding: 1.1rem 1.25rem; margin: 1.1rem 0; }
  .card.unreadable { border-style: dashed; }
  .cardhead { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; flex-wrap: wrap; }
  .cardhead h3 { margin: 0; font-size: 1.2rem; }
  .status { font-size: .78rem; padding: .15rem .6rem; border-radius: 999px; border: 1px solid #2e7d4f; color: #7fe0a8; }
  .status.ended { border-color: #5a4a1f; color: #e6c86e; }
  .pda { font-size: .85rem; word-break: break-all; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: .8rem; margin: .9rem 0; }
  .grid > div { background: #0d1119; border: 1px solid #1d2534; border-radius: 8px; padding: .6rem .75rem; }
  .label { display: block; color: #8494ad; font-size: .75rem; margin-bottom: .25rem; }
  .grid strong { font-size: 1.12rem; }
  .times { color: #8494ad; font-size: .85rem; }
  .evidence { background: #0d1119; border-left: 3px solid #3b82c4; border-radius: 0 8px 8px 0; padding: .6rem .9rem; margin: .8rem 0; }
  .evidence h4 { margin: .2rem 0 .45rem; font-size: .95rem; }
  .evidence ul { margin: 0; padding-left: 1.15rem; }
  .evidence li { margin: .25rem 0; font-size: .92rem; }
  .trade { font-weight: 600; }
  .badge { color: #e6c86e; }
  .warn { background: #171208; border: 1px solid #5a4a1f; border-radius: 10px; padding: .8rem 1rem; }
  footer { margin-top: 2.6rem; color: #7c8aa0; font-size: .85rem; border-top: 1px solid #232a38; padding-top: 1rem; }
</style>
</head>
<body>
<main>
  <h1>Agen Bukti — Evidence Agent</h1>
  <p class="tagline">An autonomous evidence agent on pm-AMM: it prices prediction markets from fresh public data, opens them at its computed fair value, trades against prices that deviate from it, and publishes its reasoning for every decision.</p>
  <p class="meta">Network: <strong>Solana devnet</strong> (test funds only) · pm-AMM program <code>${esc(PROGRAM_ID.toBase58())}</code><br>
  Agent wallet: <a href="${explorerAddr(wallet)}"><code>${esc(wallet)}</code></a></p>

  <h2>Agent balance (live at generation time)</h2>
  <div class="grid">
    <div><span class="label">SOL (devnet)</span><strong>${sol.toFixed(4)} SOL</strong></div>
    <div><span class="label">mUSDC (mock USDC, devnet)</span><strong>${mUsdc == null ? "— (could not be read)" : mUsdc.toFixed(2) + " mUSDC"}</strong></div>
  </div>

  <h2>Markets created by the agent</h2>
  ${cards}

  <h2>How the agent decides</h2>
  <p>For a binary market “SOL price &gt; strike K at time T”, the agent uses the same Gaussian no-drift assumption pm-AMM itself is built on:</p>
  <p><code>P(YES) = Φ(d),&nbsp; d = ln(S / K) / (σ · √T)</code></p>
  <ul>
    <li><strong>S</strong> — live SOL spot price from keyless public APIs (Binance → CoinGecko → Kraken → Coinbase, first success wins).</li>
    <li><strong>σ</strong> — realised volatility: standard deviation of daily log returns over 30 daily closes, annualised (×√365), from public kline/OHLC endpoints.</li>
    <li><strong>K, T</strong> — the strike is the next $5 step above spot; the horizon is 1 hour (on-chain minimum market duration is 300 s).</li>
    <li>The market is seeded at the fair value. pm-AMM only accepts seed prices in [100, 9900] bps, so a fair value outside that range opens at the nearest boundary — and the agent then trades up to 5 mUSDC against the residual mispricing whenever it exceeds 0.5 points.</li>
    <li>Every cycle appends one JSON line to <code>evidence-log.jsonl</code> (spot, σ, d, fair value, market price, action, market PDA) — the same log this dashboard is generated from.</li>
  </ul>

  <div class="warn"><strong>Honest limits.</strong> This is a devnet proof of concept: pm-AMM market resolution is still centralised, the program is unaudited, and all funds here are test funds. A 1-hour horizon with $5 strike steps makes fair values extreme (≈0% or ≈100%) most of the time — a 24-hour horizon is being evaluated for livelier markets. Any mainnet step, if it happens at all, will be deliberately small.</div>

  <footer>
    Generated ${esc(generatedWib)} WIB by <code>build-dashboard.cjs</code> from live devnet reads + <code>evidence-log.jsonl</code>. Rebuild any time with <code>node build-dashboard.cjs</code>.<br>
    Hackathon: Solana Foundation “Perps and Prediction Markets” — Concept A, Agen Bukti pm-AMM. Source: <a href="https://github.com/narida11/pm-amm-agent">github.com/narida11/pm-amm-agent</a>
  </footer>
</main>
</body>
</html>
`;

  const out = path.join(DIR, "dashboard.html");
  fs.writeFileSync(out, html);
  console.log(`OK dashboard written: ${out} (${html.length} bytes)`);
  for (const mk of markets) {
    console.log(
      mk.ok
        ? ` - ${mk.pda} "${mk.name}" YES ${pct(mk.price)} · ${mk.ended ? "ENDED" : "LIVE"} · endTs ${mk.endTs}`
        : ` - ${mk.pda} UNREADABLE: ${mk.error}`
    );
  }
  console.log(`wallet ${wallet}: ${sol.toFixed(4)} SOL · ${mUsdc} mUSDC`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
