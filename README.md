# TailGuard — Solana Long-Tail Execution, LP Backtester & RWA Risk Engine

> **Built for [Long Tail: A CoinGecko API Hackathon on Solana](https://superteam.fun/earn/hackathon/long-tail) — Track: Trading & Financial Markets.**  
> **Market & onchain data powered by [CoinGecko API](https://www.coingecko.com/en/api).**  
> *Disclaimer: All risk scores, slippage simulations, TWAP recommendations, and CLMM LP backtest metrics are computed locally by TailGuard's quantitative engine—they are NOT CoinGecko API fields and do not constitute financial advice.*

## What TailGuard Solves

Traders, liquidity providers (LPs), and treasuries operating beyond the top 100 coins on Solana—across long-tail SPL tokens and tokenized equities/commodities (RWAs)—face three invisible execution traps:
1. **Hidden Execution Impact:** Thin DEX pools suffer severe slippage on moderate order sizes; traders rarely know whether to market-swap or split into TWAP slices.
2. **Illusory LP Fee APRs:** Headline DEX pool yields hide concentrated-liquidity (CLMM) impermanent loss and out-of-range downtime during volatile regimes.
3. **Authority, Concentration & RWA Basis Risk:** Unrevoked mint/freeze authorities, extreme top-holder concentration, and off-hours tokenized stock depegs can destroy capital before a trade settles.

**TailGuard** combines **CoinGecko API** market/pool/OHLCV/holder/RWA data with **independent live Solana JSON-RPC verification** to make every number auditable and every risk visible before capital moves.

---

## Quick Start (Zero External Dependencies — Node 18+/24)

```bash
cp env.example .env
# Add your CoinGecko Analyst/Pro API key to .env (or leave blank for live public fallback mode)
npm start
# Open http://localhost:5173
```

Run the automated quantitative & server verification test suite:
```bash
npm test
```

---

## How CoinGecko API Is Used

All CoinGecko API requests execute strictly through a **server-side proxy (`src/coingecko.mjs`)** with an in-memory TTL cache and endpoint allowlist. The browser **never** receives `COINGECKO_API_KEY`.

| Feature | CoinGecko API Endpoint | Mode |
|---|---|---|
| Live Solana Long-Tail Pool Radar | `/onchain/networks/solana/trending_pools`, `/onchain/networks/solana/new_pools`, `/onchain/pools/megafilter` | Public + Analyst+ |
| Token Metadata, GT Score & Pool Depth | `/onchain/networks/solana/tokens/{address}?include=top_pools`, `/onchain/networks/solana/tokens/{address}/info` | All |
| Real Historical CLMM LP Backtesting | `/onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=4&limit=180` | All |
| Holder & Smart-Money Risk Signals | `/onchain/networks/solana/tokens/{address}/top_holders`, `/top_traders`, `/onchain/wallets/{address}/pnl` | Analyst+ |
| Tokenized Asset (RWA) Parity Spread | `/rwas/list`, `/rwas/{id}`, `/rwas/{id}/tickers`, `/simple/price` | Analyst+ / All |

Every API call is logged in the UI's **Data Provenance X-Ray Drawer** so judges can trace every displayed number to its exact CoinGecko endpoint or Solana RPC method.

---

## How Solana Is Used

1. **Direct Solana Mainnet JSON-RPC Independent Verification (`src/solana-rpc.mjs`):**
   - Calls `getAccountInfo` (`jsonParsed`) on any SPL / Token-2022 mint address to independently confirm `mintAuthority`, `freezeAuthority`, token program type, and decimals directly from Solana chain state—cross-checking CoinGecko security metadata.
   - Calls `getTokenSupply` and `getTokenLargestAccounts` to compute live Top-10 and Top-20 onchain holder concentration directly from Solana RPC.
   - Supports live wallet balance inspection (`getBalance` + `getTokenAccountsByOwner`) and optional Phantom/Solflare browser wallet connection (`window.solana`) for one-click wallet inspection.
2. **Solana-Native AMM / CLMM Quantitative Models (`src/quant-engine.mjs`):**
   - Simulates Constant-Product (Raydium AMM) and Concentrated-Liquidity (Orca Whirlpools / Raydium CLMM) execution impact, optimal TWAP slicing, and historical OHLCV LP range backtesting tailored to Solana pool liquidity distributions.
3. **Paper-Trade & LP Decision Ledger:**
   - Records structured simulated entries (Buy / LP / Watch / Avoid) with pre-trade risk snapshots, pool addresses, and live mark-to-market PnL tracking.

---

## Screenshots

*(Capture 3 live screenshots once deployed and save to `docs/` before submitting:)*
- `docs/01-pool-radar-and-rpc-audit.png` — Live Solana Pool Radar + Side-by-Side CoinGecko & Solana RPC Authority Audit
- `docs/02-clmm-lp-backtester.png` — Real OHLCV Concentrated-Liquidity LP Backtester (LP Equity vs HODL & Time-in-Range)
- `docs/03-slippage-twap-and-rwa-spread.png` — CPMM/CLMM Order Impact Curve, TWAP Slicer & Tokenized Stock Parity Monitor

---

## Data Attribution

Cryptocurrency prices, DEX pool liquidity, OHLCV candles, holder metrics, and tokenized asset market data are powered by **[CoinGecko API](https://www.coingecko.com/en/api)** in accordance with the [CoinGecko Attribution Guide](https://brand.coingecko.com/resources/attribution-guide).
