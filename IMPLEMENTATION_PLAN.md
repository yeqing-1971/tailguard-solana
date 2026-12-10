# Implementation Plan — TailGuard (CoinGecko × Superteam Long Tail Hackathon)

**Target Track:** [Long Tail: Trading & Financial Markets with Coingecko Data](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)  
**Submission Deadline:** **December 15, 2026 — 23:59:59 UTC** *(6 days left)*  
**Winners Announced & USDC Payout:** **December 22, 2026 — 12:00 UTC** *(Direct USDC on Solana: $3,000 1st / $2,000 2nd / $1,250 3rd + $5,988 1-yr CoinGecko API Lite plan)*

---

## 1. Why This Architecture Wins the Judging Rubric

Official Track Prompt:
> *"Build tools that help traders, LPs and treasuries find, size, execute and manage positions on Solana. Trading bots, backtesters, risk dashboards, LP planners and execution tools all count. Coingecko API covers tokenized stocks, ETFs and commodities as well as crypto, so your tool can work across both. **The numbers must be right and the risk visible. You don't need to show profits.**"*

Official Disqualification Guardrails (from `KIT.md`):
- **No reskinned recipes:** Official Builder Kit already ships a simple `trading-screener` (megafilter + Buy/Watch/Avoid score). **TailGuard** goes far beyond screening: it is a **Quantitative Execution Impact Simulator, CLMM LP Range Backtester, RWA Basis-Spread Monitor, and Independent Solana RPC Authority Verifier**.
- **No leaked API keys:** All CoinGecko calls run strictly server-side through `src/coingecko.mjs` with an explicit endpoint allowlist. Browser code never sees `COINGECKO_API_KEY`.
- **Clear attribution & disclaimers:** UI and README carry official CoinGecko API attribution and clearly separate raw CoinGecko market data from TailGuard's own computed risk scores, slippage models, and LP backtests.

---

## 2. System Architecture & Exact Endpoint Matrix

```
Browser UI (public/index.html + app.js + Canvas Backtest Chart)
   │  (Zero API keys; Phantom/Solflare optional wallet fill)
   ▼
Node.js Server (src/server.mjs — Zero npm deps, Node 18+/24 ESM)
   ├── src/coingecko.mjs (Server-side proxy + 45s TTL cache + Pro/Public dual-mode)
   │     ├── Analyst/Pro: https://pro-api.coingecko.com/api/v3 (x-cg-pro-api-key)
   │     │     • GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score
   │     │     • GET /onchain/networks/solana/trending_pools
   │     │     • GET /onchain/networks/solana/tokens/{addr}/info
   │     │     • GET /onchain/networks/solana/tokens/{addr}?include=top_pools
   │     │     • GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=4&limit=180
   │     │     • GET /onchain/networks/solana/tokens/{addr}/top_holders (Analyst+)
   │     │     • GET /onchain/networks/solana/tokens/{addr}/top_traders (Analyst+)
   │     │     • GET /onchain/wallets/{addr}/pnl?networks=solana (Analyst+)
   │     │     • GET /rwas/list, /rwas/{id}, /rwas/{id}/tickers (Analyst+)
   │     └── Fallback (no key yet): public api.geckoterminal.com/api/v2 + api.coingecko.com/api/v3
   ├── src/solana-rpc.mjs (Live Solana Mainnet JSON-RPC Independent Verifier)
   │     • getAccountInfo (jsonParsed) → Live mintAuthority, freezeAuthority, Token vs Token-2022
   │     • getTokenSupply → Live exact circulating supply & decimals
   │     • getTokenLargestAccounts → Live Top-20 holder concentration (%)
   │     • getBalance / getTokenAccountsByOwner → Wallet holdings verification
   ├── src/quant-engine.mjs (Auditable Pure-Math Quantitative Core)
   │     • CPMM & CLMM execution slippage + optimal TWAP slice calculator
   │     • CLMM (Orca/Raydium) LP range backtester over real CoinGecko OHLCV candles
   │     • RWA / Tokenized Stock basis-spread & depeg monitor
   │     • Composite 0–100 Execution Safety Score with verifiable data citations
   └── data/paper-ledger.json (Persistent Paper-Trade & LP Decision Log w/ live MTM PnL)
```

---

## 3. 3-Day Sprint Execution Checklist (Dec 9 – Dec 12, Buffer Until Dec 15)

### Day 1 (Dec 9 — DONE IN THIS SCAFFOLD)
- [x] Zero-dependency Node ESM server + CoinGecko Pro/Public dual-mode proxy + TTL cache.
- [x] Live Solana Mainnet JSON-RPC mint/freeze/supply/top-holder verifier.
- [x] Mathematically verified CPMM/CLMM slippage simulator, CLMM LP candle backtester, RWA basis-spread engine, and transparent composite risk engine.
- [x] Institutional dark-terminal Web UI with Canvas backtest visualizer, paper-trade ledger, and X-Ray provenance drawer.
- [x] Automated `node --test` unit + live integration test suite.
- [ ] **Human 5% Action:** Submit CoinGecko Analyst API key form (`https://tally.so/r/4arjxO`) using Superteam Earn profile (**MUST submit before Dec 12 23:59 UTC**).

### Day 2 (Dec 10–11 — Analyst Key Activation & Edge Features)
- [ ] Drop Analyst `COINGECKO_API_KEY` into `.env` and verify live Analyst endpoints (`/onchain/pools/megafilter`, `/top_holders`, `/top_traders`, `/wallets/{addr}/pnl`, `/rwas/{id}`).
- [ ] Add live **Smart-Money Top-Trader PnL Flow** panel (correlates a token's `/top_traders` with `/wallets/{addr}/pnl` to surface whether profitable wallets are accumulating or exiting).
- [ ] Add live **Tokenized Stocks & Gold (RWA) Arbitrage Desk** pulling `/rwas/list` + `/rwas/{id}/tickers` compared live against Solana DEX pools (Raydium/Orca/Meteora).
- [ ] Add one-click **Jupiter v6 Quote Cross-Check** (optional read-only route quote comparison against TailGuard's mathematical impact curve — zero wallet spend required!).
- [ ] Capture 3 crisp high-resolution screenshots into `docs/` and embed in `README.md`.

### Day 3 (Dec 12 — Deploy, Video & Submit Early!)
- [ ] Deploy Node server to Render / Railway / Fly.io with `COINGECKO_API_KEY` stored as a secret env var (never in repo).
- [ ] Push clean public GitHub repository (run key-leak grep check before pushing!).
- [ ] Record 2m45s screen demo following `DEMO_SCRIPT.md` and upload to YouTube/Loom (public/unlisted viewable with link).
- [ ] Submit on Superteam Earn (`https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data`) — **3 full days ahead of Dec 15 deadline**, freeing Dec 12–15 for a 2nd independent submission (CoinGecko `Seeker Mobile` / `Consumer Apps`, or `QNX Global Hackathon`)!
