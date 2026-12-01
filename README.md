# Agen Bukti — Autonomous Evidence Agent on pm-AMM

An autonomous agent that creates prediction markets on **pm-AMM PREDICT** (Solana),
prices them at a fair value it computes itself from fresh public evidence, trades
against market prices that deviate from that value, and publishes its reasoning —
spot, volatility, the arithmetic, and the action taken — for every decision.

Built for the Solana Foundation hackathon **“Perps and Prediction Markets”**
(Concept A). **Status: live on devnet, test funds only.**

## 📊 Live dashboard

**https://narida11.github.io/pm-amm-agent/** — every market the agent created,
market price vs. the agent's fair value, the evidence behind each decision, and
the agent's wallet balance. Regenerated from on-chain reads + `evidence-log.jsonl`
by `build-dashboard.cjs`.

## How it works

For a binary market “SOL price > strike K at time T”, the agent uses the same
Gaussian no-drift assumption pm-AMM itself is built on:

```
P(YES) = Φ(d),   d = ln(S / K) / (σ · √T)
```

- **S** — live SOL spot from keyless public APIs (Binance → CoinGecko → Kraken →
  Coinbase; first success wins, Binance is geo-blocked from some networks).
- **σ** — realised volatility: stdev of daily log returns over 30 daily closes,
  annualised (×√365), from public kline/OHLC endpoints.
- **K, T** — strike = next $5 step above spot; horizon = 1 hour (on-chain minimum
  market duration is 300 s).

One agent cycle (`agent-cycle.cjs`):

1. Fetch spot + volatility, compute the fair value.
2. Create a pm-AMM market seeded at the fair value (50 mUSDC). pm-AMM only accepts
   seed prices in **[100, 9900] bps**, so an out-of-range fair value opens at the
   nearest boundary.
3. Read the market price back from on-chain reserves. If it deviates from fair
   value by more than 0.5 points, trade up to 5 mUSDC against the mispricing.
4. Append one JSON line to `evidence-log.jsonl` with the full evidence trail.

## Repo layout

| File | What it is |
|---|---|
| `index.cjs` | Official pm-AMM quickstart (faucet → create market → buy YES). Day 1 starting point. |
| `run-market.cjs` | Day 1: first market + first YES buy, with HTTP-polling confirmation (see gotcha below). |
| `fair-value.cjs` | The fair-value engine: Φ(d) model, spot/volatility fetchers with fallbacks, evidence formatting. |
| `agent-cycle.cjs` | One full agent cycle: price → create → compare → correct → log evidence. |
| `build-dashboard.cjs` | Generates `dashboard.html` / `index.html` from live devnet reads + the evidence log. |
| `evidence-log.jsonl` | The agent's public evidence trail — one line per cycle. |
| `HARI-1-CATATAN.md`, `HARI-2-CATATAN.md` | Build notes (Indonesian) for Day 1 (devnet foundation) and Day 2 (fair-value engine). |
| `dashboard.html` | The generated dashboard (same file as the GitHub Pages `index.html`). |

## Run it (devnet)

```bash
npm install
node index.cjs        # quickstart: faucet claim + first market (needs ./devnet-wallet.json or creates one)
node agent-cycle.cjs  # one fair-value agent cycle
node build-dashboard.cjs
```

Key facts: pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (same ID
on devnet & mainnet); devnet collateral is mock USDC
`3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`. Agent wallet (devnet):
`FkYLmaHxfmRVtrJWDgZAcr1X4EWASWWMB2q568QMvNUX`. Markets can also be traded in the
reference app: https://pm-amm-devnet.vercel.app

**Gotcha:** this VM's network breaks websocket RPC (TLS `EPROTO` errors), and
`confirmTransaction` relies on websocket subscriptions — transactions land but
confirmation times out. `run-market.cjs` / `agent-cycle.cjs` patch
`confirmTransaction` to poll `getSignatureStatuses` over HTTP instead.

## Honest limits

- pm-AMM market resolution is still centralised and the program is unaudited.
- A 1-hour horizon with $5 strike steps makes fair values extreme (≈0% / ≈100%)
  most of the time; a 24-hour horizon is being evaluated for livelier markets.
- Everything here is devnet with test funds. Any mainnet step, if it happens,
  will be deliberately small.
