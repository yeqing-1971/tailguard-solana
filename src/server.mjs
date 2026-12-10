/**
 * TailGuard — Zero-Dependency Node HTTP Server
 *
 * Serves:
 * - Static Web UI (`public/`)
 * - REST API endpoints combining server-side CoinGecko API + live Solana Mainnet JSON-RPC
 * - Persistent paper-trade & LP position ledger (`data/paper-ledger.json`)
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cgFetch,
  getApiMode,
  getSolanaLongTailPools,
  getSolanaTokenBundle,
  getRwaReferencePrice,
  isAllowedCgPath,
} from "./coingecko.mjs";
import {
  auditSolanaMintOnchain,
  inspectSolanaWalletRpc,
  isValidSolanaAddress,
} from "./solana-rpc.mjs";
import {
  backtestConcentratedLP,
  computeCompositeRiskReport,
  computeRwaParitySpread,
  simulateExecutionImpact,
  MODEL_DISCLAIMER,
} from "./quant-engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");
const LEDGER_PATH = path.join(DATA_DIR, "paper-ledger.json");

// Lightweight zero-dependency .env loader
function loadEnvFile() {
  const envPath = path.join(ROOT_DIR, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnvFile();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function readLedger() {
  try {
    if (!fs.existsSync(LEDGER_PATH)) return [];
    return JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
  } catch {
    return [];
  }
}

function writeLedger(entries) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(entries, null, 2));
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 65_536) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(reqPath, res) {
  const rel = reqPath === "/" ? "/index.html" : reqPath;
  const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(fullPath).pipe(res);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    try {
      // 1. Health & Runtime Mode (never exposes API key!)
      if (req.method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, {
          ok: true,
          app: "TailGuard — Solana Execution & LP Risk Engine",
          coingeckoMode: getApiMode(),
          hasAnalystKey: getApiMode() === "analyst-pro",
          solanaRpc: process.env.SOLANA_RPC_URL ? "custom" : "mainnet-beta-public",
          disclaimer: MODEL_DISCLAIMER,
          timestamp: new Date().toISOString(),
        });
      }

      // 2. Trending Solana Long-Tail Pools Radar
      if (req.method === "GET" && pathname === "/api/solana/pools/trending") {
        const limit = Math.min(25, Math.max(1, Number(url.searchParams.get("limit")) || 12));
        const data = await getSolanaLongTailPools(limit);
        return sendJson(res, 200, data);
      }

      // 3. Full Token / Pool Deep Execution + Solana RPC + CLMM Backtest Analysis
      if (req.method === "GET" && pathname.startsWith("/api/analyze/")) {
        const mint = decodeURIComponent(pathname.slice("/api/analyze/".length)).trim();
        if (!isValidSolanaAddress(mint)) {
          return sendJson(res, 400, { error: "Invalid Solana base58 mint address" });
        }

        const tradeSizeUsd = Number(url.searchParams.get("tradeSizeUsd")) || 10_000;
        const lowerPct = Number(url.searchParams.get("lowerPct")) || -20;
        const upperPct = Number(url.searchParams.get("upperPct")) || 25;
        const feeBps = Number(url.searchParams.get("feeBps")) || 25;
        const maxSlippageBps = Number(url.searchParams.get("maxSlippageBps")) || 100;
        const poolAddress = url.searchParams.get("poolAddress") || undefined;

        const [cgBundle, solanaAudit] = await Promise.all([
          getSolanaTokenBundle(mint, { poolAddress }),
          auditSolanaMintOnchain(mint),
        ]);

        const traces = [...cgBundle.traces, ...solanaAudit.traces];
        const pool = cgBundle.primaryPool;
        const executionSim = pool
          ? simulateExecutionImpact({
              tradeSizeUsd,
              poolReserveUsd: pool.reserveUsd,
              feeBps,
              maxSlippageBps,
            })
          : null;

        let lpBacktest = null;
        if (cgBundle.candles.length >= 2) {
          lpBacktest = backtestConcentratedLP({
            candles: cgBundle.candles,
            depositUsd: tradeSizeUsd,
            lowerPct,
            upperPct,
            feeTierBps: feeBps,
            poolReserveUsd: pool?.reserveUsd || 500_000,
            fallbackDailyVolUsd: pool?.vol24h || 150_000,
          });
        }

        const riskReport = computeCompositeRiskReport({
          pool,
          tokenInfo: cgBundle.tokenInfo,
          solanaAudit,
          executionSim,
          lpBacktest,
        });

        return sendJson(res, 200, {
          mint,
          mode: cgBundle.mode,
          token: cgBundle.token,
          tokenInfo: cgBundle.tokenInfo,
          primaryPool: pool,
          topPools: cgBundle.topPools,
          solanaAudit,
          executionSim,
          lpBacktest,
          riskReport,
          topHolders: cgBundle.topHolders,
          topTraders: cgBundle.topTraders,
          traces,
          attribution: "Data powered by CoinGecko API + Solana Mainnet JSON-RPC",
        });
      }

      // 4. Standalone Execution Slippage & TWAP Recalculation (instant client slider updates)
      if (req.method === "POST" && pathname === "/api/simulate/execution") {
        const body = await readJsonBody(req);
        const sim = simulateExecutionImpact(body);
        return sendJson(res, 200, sim);
      }

      // 5. Tokenized Asset (RWA / xStocks / Gold) Parity Spread Monitor
      if (req.method === "POST" && pathname === "/api/rwa/spread") {
        const body = await readJsonBody(req);
        let referencePriceUsd = Number(body.referencePriceUsd) || 0;
        let traces = [];
        let refSource = "manual-input";

        if (referencePriceUsd <= 0 && (body.rwaId || body.coinId)) {
          const ref = await getRwaReferencePrice({ rwaId: body.rwaId, coinId: body.coinId });
          referencePriceUsd = ref.referencePriceUsd || 0;
          traces = ref.traces;
          refSource = ref.source;
        }

        const result = computeRwaParitySpread({
          assetLabel: body.assetLabel,
          solanaPoolPriceUsd: body.solanaPoolPriceUsd,
          referencePriceUsd,
          poolReserveUsd: body.poolReserveUsd,
        });
        return sendJson(res, 200, { ...result, referenceSource: refSource, traces });
      }

      // 6. Solana Wallet Onchain Inspection (RPC + optional Analyst PnL)
      if (req.method === "GET" && pathname.startsWith("/api/wallet/")) {
        const wallet = decodeURIComponent(pathname.slice("/api/wallet/".length)).trim();
        if (!isValidSolanaAddress(wallet)) {
          return sendJson(res, 400, { error: "Invalid Solana wallet address" });
        }
        const rpcData = await inspectSolanaWalletRpc(wallet);
        let cgPnl = null;
        const traces = [...rpcData.traces];
        if (getApiMode() === "analyst-pro") {
          try {
            const pnlRes = await cgFetch(`/onchain/wallets/${wallet}/pnl`, { networks: "solana" });
            traces.push(pnlRes.trace);
            cgPnl = pnlRes.data;
          } catch (e) {
            if (e.trace) traces.push(e.trace);
          }
        }
        return sendJson(res, 200, { ...rpcData, cgPnl, traces });
      }

      // 7. Paper-Trade & LP Decision Ledger (GET / POST / DELETE)
      if (pathname === "/api/paper-trades") {
        if (req.method === "GET") {
          return sendJson(res, 200, { entries: readLedger() });
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const entry = {
            id: `tg_${Date.now().toString(36)}`,
            createdAt: new Date().toISOString(),
            action: String(body.action || "WATCH").toUpperCase(),
            symbol: String(body.symbol || "UNKNOWN").slice(0, 32),
            mint: String(body.mint || ""),
            poolAddress: String(body.poolAddress || ""),
            entryPriceUsd: Number(body.entryPriceUsd) || 0,
            sizeUsd: Number(body.sizeUsd) || 0,
            riskScore: Number(body.riskScore) || 0,
            verdict: String(body.verdict || ""),
            notes: String(body.notes || "").slice(0, 300),
          };
          const list = readLedger();
          list.unshift(entry);
          writeLedger(list.slice(0, 100));
          return sendJson(res, 201, { entry, total: list.length });
        }
        if (req.method === "DELETE") {
          const id = url.searchParams.get("id");
          const list = readLedger().filter((e) => e.id !== id);
          writeLedger(list);
          return sendJson(res, 200, { ok: true, total: list.length });
        }
      }

      // 8. Allowlisted Server-Side CoinGecko Proxy (`/api/cg/...`)
      if (req.method === "GET" && pathname.startsWith("/api/cg/")) {
        const cgPath = pathname.slice("/api/cg".length);
        if (!isAllowedCgPath(cgPath)) {
          return sendJson(res, 403, { error: "Endpoint not in TailGuard proxy allowlist" });
        }
        const params = Object.fromEntries(url.searchParams.entries());
        const out = await cgFetch(cgPath, params);
        return sendJson(res, 200, out);
      }

      // 9. Static UI Assets
      if (req.method === "GET") {
        return serveStatic(pathname, res);
      }

      return sendJson(res, 405, { error: "Method Not Allowed" });
    } catch (err) {
      return sendJson(res, err.status || 500, {
        error: err.message || "Internal Server Error",
        trace: err.trace || null,
      });
    }
  });
}

// Start server only when executed directly (allows tests to import createServer cleanly)
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 5173;
  const server = createServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `[TailGuard] Running on http://127.0.0.1:${port} | CoinGecko mode: ${getApiMode()}`
    );
  });
}
