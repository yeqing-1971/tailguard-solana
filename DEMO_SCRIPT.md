# TailGuard — 2m45s Demo Video Script (CoinGecko Long Tail Hackathon)

**Max Allowed Length:** 3:00 (Target **2:40–2:45** — crisp, zero fluff, judges see live code & real Solana data immediately).  
**Upload:** Public or Unlisted YouTube / Loom (must be viewable by anyone with the link).

---

### [0:00 – 0:25] Hook & The Problem
- **Screen:** TailGuard live dashboard (`http://localhost:5173` or deployed URL) showing live Solana long-tail pools.
- **Voiceover:** *"Trading or LPing long-tail Solana tokens—and tokenized stocks on Solana—looks easy until hidden pool slippage, unrevoked mint authorities, or concentrated-LP impermanent loss wipe out your edge. I built **TailGuard**, a quantitative execution simulator, CLMM LP backtester, and RWA parity monitor powered by the **CoinGecko API** and independently verified against live **Solana Mainnet JSON-RPC**."*

### [0:25 – 1:05] Live Token Audit: CoinGecko API + Solana RPC Cross-Check
- **Screen:** Click a live trending Solana pool from the Pool Radar (or paste JUP / BONK / a trending long-tail mint). Show the **Composite Execution Safety Breakdown** AND the **Solana RPC Onchain Audit** card side by side.
- **Voiceover:** *"When you inspect any Solana mint, TailGuard hits our server-side CoinGecko proxy—keeping our Analyst API key completely off the client—to pull pool reserves, GT Score, volume, and holders, while simultaneously calling Solana Mainnet JSON-RPC (`getAccountInfo`, `getTokenSupply`, `getTokenLargestAccounts`) to verify mint authority, freeze authority, and Top-20 holder concentration straight from chain state. Every TailGuard risk score is transparently decomposed and labeled as our own model, separate from raw CoinGecko fields."*

### [1:05 – 1:50] Execution Slippage Curve & Real-OHLCV CLMM LP Backtester
- **Screen:** Enter `$25,000` order size → show CPMM vs CLMM price impact jump and TailGuard's **Optimal TWAP Slice Plan**. Then switch to the **CLMM LP Range Backtester**, adjust range (`-15% / +15%`), click **Run Backtest**, and point to the Canvas chart comparing **LP Equity vs HODL**, **Time-in-Range %**, **Fees Earned**, and **Impermanent Loss**.
- **Voiceover:** *"Before committing capital, traders enter an order size to see exact CPMM and CLMM slippage plus an optimal TWAP split. For liquidity providers, TailGuard fetches real historical OHLCV candles from CoinGecko and runs a deterministic concentrated-liquidity backtest—showing whether fee income actually beats impermanent loss and out-of-range downtime."*

### [1:50 – 2:25] RWA / Tokenized Stock Parity Monitor & Paper-Trade Ledger
- **Screen:** Show the **RWA Parity Monitor** (comparing Solana DEX price vs reference price in basis points) → click **Log Paper Position** → show the persistent Paper-Trade & LP Decision Ledger → open the **Data Provenance X-Ray** drawer showing every CoinGecko endpoint & Solana RPC call with latency.
- **Voiceover:** *"Because CoinGecko covers tokenized equities and commodities alongside 51 million onchain tokens, TailGuard monitors Solana RWA DEX parity spreads to catch off-hours premiums. Every decision logs into the Paper Ledger for mark-to-market tracking, and our X-Ray drawer lets anyone audit every single CoinGecko API and Solana RPC call behind every number."*

### [2:25 – 2:45] Close & Verification
- **Screen:** Show `npm test` passing in terminal + public GitHub repo + CoinGecko attribution footer.
- **Voiceover:** *"TailGuard runs zero-dependency on Node.js with full unit tests for its execution and CLMM math, live Solana RPC verification, and zero leaked keys. Repo, live deployment, and setup guide are linked below—thanks for watching!"*
