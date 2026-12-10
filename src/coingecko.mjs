/**
 * TailGuard — Server-Side CoinGecko API Client & Proxy
 *
 * Security rule (CoinGecko Long Tail Hackathon):
 * - COINGECKO_API_KEY stays strictly server-side in `.env`.
 * - Browser clients NEVER see the API key; all requests flow through this module.
 * - Automatically uses CoinGecko Pro/Analyst API (`https://pro-api.coingecko.com/api/v3`)
 *   when `COINGECKO_API_KEY` is configured, and falls back to live public CoinGecko /
 *   GeckoTerminal endpoints when running key-free locally.
 */

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const PUBLIC_CG_BASE = "https://api.coingecko.com/api/v3";
const PUBLIC_GT_BASE = "https://api.geckoterminal.com/api/v2";

const ALLOWED_PATH_PREFIXES = [
  "/onchain/networks/solana/",
  "/onchain/simple/networks/solana/",
  "/onchain/pools/megafilter",
  "/onchain/wallets/",
  "/rwas",
  "/simple/price",
  "/coins/markets",
  "/coins/categories",
  "/search/trending",
];

const cache = new Map();
const DEFAULT_TTL_MS = 45_000;

export function getApiMode(apiKey = process.env.COINGECKO_API_KEY) {
  return apiKey && apiKey.trim().length > 0 ? "analyst-pro" : "public-live";
}

export function isAllowedCgPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..")) {
    return false;
  }
  return ALLOWED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function buildQuery(params = {}) {
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && v !== ""
  );
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : "";
}

/**
 * Translates a CoinGecko Pro `/onchain/...` path to public GeckoTerminal `/api/v2/...`
 * when running without an Analyst key so live Solana demos work out-of-the-box.
 */
function resolveUpstreamUrl(path, query, apiKey) {
  if (apiKey && apiKey.trim().length > 0) {
    return {
      url: `${PRO_BASE}${path}${query}`,
      headers: {
        Accept: "application/json",
        "x-cg-pro-api-key": apiKey.trim(),
        "User-Agent": "TailGuard-Solana-Risk-Engine/1.0",
      },
      mode: "analyst-pro",
      displayEndpoint: `${path}${query}`,
    };
  }

  if (path.startsWith("/onchain/")) {
    const gtPath = path.replace(/^\/onchain/, "");
    return {
      url: `${PUBLIC_GT_BASE}${gtPath}${query}`,
      headers: {
        Accept: "application/json;version=20230302",
        "User-Agent": "TailGuard-Solana-Risk-Engine/1.0",
      },
      mode: "public-geckoterminal",
      displayEndpoint: `${path}${query} (public GT fallback)`,
    };
  }

  return {
    url: `${PUBLIC_CG_BASE}${path}${query}`,
    headers: {
      Accept: "application/json",
      "User-Agent": "TailGuard-Solana-Risk-Engine/1.0",
    },
    mode: "public-coingecko",
    displayEndpoint: `${path}${query} (public CG fallback)`,
  };
}

export async function cgFetch(path, params = {}, opts = {}) {
  if (!isAllowedCgPath(path)) {
    throw new Error(`Disallowed CoinGecko API path: ${path}`);
  }

  const apiKey = opts.apiKey ?? process.env.COINGECKO_API_KEY ?? "";
  const query = buildQuery(params);
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const cacheKey = `${getApiMode(apiKey)}:${path}${query}`;

  const cached = cache.get(cacheKey);
  if (!opts.fresh && cached && Date.now() - cached.at < ttlMs) {
    return {
      data: cached.data,
      trace: {
        provider: "CoinGecko API",
        endpoint: cached.displayEndpoint,
        mode: cached.mode,
        cached: true,
        status: 200,
        ms: 0,
      },
    };
  }

  const { url, headers, mode, displayEndpoint } = resolveUpstreamUrl(path, query, apiKey);
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 12_000);

  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const ms = Date.now() - t0;
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 300) };
    }

    if (!res.ok) {
      const err = new Error(
        `CoinGecko upstream HTTP ${res.status} on ${path}: ${
          parsed?.status?.error_message || parsed?.errors?.[0]?.title || text.slice(0, 180)
        }`
      );
      err.status = res.status;
      err.trace = {
        provider: "CoinGecko API",
        endpoint: displayEndpoint,
        mode,
        cached: false,
        status: res.status,
        ms,
      };
      throw err;
    }

    cache.set(cacheKey, { data: parsed, at: Date.now(), mode, displayEndpoint });
    return {
      data: parsed,
      trace: {
        provider: "CoinGecko API",
        endpoint: displayEndpoint,
        mode,
        cached: false,
        status: res.status,
        ms,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches trending and newly created Solana pools (or Analyst megafilter if Pro key is present).
 */
export async function getSolanaLongTailPools(limit = 16) {
  const traces = [];
  const mode = getApiMode();

  // If Analyst key is present, enrich with /onchain/pools/megafilter (Analyst+)
  let rawPools = [];
  if (mode === "analyst-pro") {
    try {
      const res = await cgFetch("/onchain/pools/megafilter", {
        networks: "solana",
        checks: "good_gt_score",
        sort: "h24_volume_usd_desc",
        page: 1,
      });
      traces.push(res.trace);
      rawPools = res.data?.data ?? [];
    } catch (e) {
      if (e.trace) traces.push(e.trace);
    }
  }

  if (rawPools.length === 0) {
    const res = await cgFetch("/onchain/networks/solana/trending_pools", {
      include: "base_token,quote_token,dex",
      page: 1,
    });
    traces.push(res.trace);
    rawPools = res.data?.data ?? [];
  }

  const pools = rawPools.slice(0, limit).map(normalizePool);
  return { pools, traces, mode };
}

export function normalizePool(pool) {
  const a = pool?.attributes ?? {};
  const rel = pool?.relationships ?? {};
  const baseId = rel?.base_token?.data?.id ?? "";
  const quoteId = rel?.quote_token?.data?.id ?? "";
  const dexId = rel?.dex?.data?.id ?? "solana-dex";
  const baseMint = baseId.replace(/^solana_/, "");
  const quoteMint = quoteId.replace(/^solana_/, "");

  const reserveUsd = Number(a.reserve_in_usd ?? 0) || 0;
  const vol24h = Number(a.volume_usd?.h24 ?? 0) || 0;
  const priceUsd = Number(a.base_token_price_usd ?? 0) || 0;
  const fdvUsd = Number(a.fdv_usd ?? 0) || 0;
  const priceChange24h = Number(a.price_change_percentage?.h24 ?? 0) || 0;
  const buys24h = Number(a.transactions?.h24?.buys ?? 0) || 0;
  const sells24h = Number(a.transactions?.h24?.sells ?? 0) || 0;

  return {
    id: pool?.id ?? "",
    poolAddress: a.address ?? "",
    name: a.name ?? "Unknown Pool",
    dex: dexId,
    baseMint,
    quoteMint,
    priceUsd,
    reserveUsd,
    vol24h,
    fdvUsd,
    priceChange24h,
    buys24h,
    sells24h,
    poolCreatedAt: a.pool_created_at ?? null,
    turnoverRatio: reserveUsd > 0 ? vol24h / reserveUsd : 0,
  };
}

/**
 * Fetches full CoinGecko token profile, top pools, OHLCV candles, and optional Analyst holder/trader data.
 */
export async function getSolanaTokenBundle(mintAddress, opts = {}) {
  const traces = [];
  const mode = getApiMode();

  const [tokenRes, infoRes] = await Promise.allSettled([
    cgFetch(`/onchain/networks/solana/tokens/${mintAddress}`, { include: "top_pools" }),
    cgFetch(`/onchain/networks/solana/tokens/${mintAddress}/info`),
  ]);

  let tokenData = null;
  let topPools = [];
  if (tokenRes.status === "fulfilled") {
    traces.push(tokenRes.value.trace);
    tokenData = tokenRes.value.data?.data ?? null;
    const included = tokenRes.value.data?.included ?? [];
    topPools = included.filter((x) => x.type === "pool").map(normalizePool);
  } else if (tokenRes.reason?.trace) {
    traces.push(tokenRes.reason.trace);
  }

  let tokenInfo = null;
  if (infoRes.status === "fulfilled") {
    traces.push(infoRes.value.trace);
    tokenInfo = infoRes.value.data?.data?.attributes ?? null;
  } else if (infoRes.reason?.trace) {
    traces.push(infoRes.reason.trace);
  }

  // Pick requested pool or highest-liquidity pool
  topPools.sort((a, b) => b.reserveUsd - a.reserveUsd);
  const primaryPool =
    (opts.poolAddress && topPools.find((p) => p.poolAddress === opts.poolAddress)) ||
    topPools[0] ||
    null;

  let candles = [];
  if (primaryPool?.poolAddress) {
    try {
      const ohlcvRes = await cgFetch(
        `/onchain/networks/solana/pools/${primaryPool.poolAddress}/ohlcv/hour`,
        { aggregate: 4, limit: 120 }
      );
      traces.push(ohlcvRes.trace);
      const list = ohlcvRes.data?.data?.attributes?.ohlcv_list ?? [];
      // CoinGecko/GT returns newest-first [ts, o, h, l, c, v]; reverse to chronological ascending
      candles = list
        .map(([ts, o, h, l, c, v]) => ({
          ts: Number(ts),
          open: Number(o),
          high: Number(h),
          low: Number(l),
          close: Number(c),
          volume: Number(v),
        }))
        .filter((x) => x.close > 0)
        .sort((a, b) => a.ts - b.ts);
    } catch (e) {
      if (e.trace) traces.push(e.trace);
    }
  }

  // Analyst+ enrichment: Top Holders & Top Traders (gracefully skipped in public fallback mode)
  let topHolders = null;
  let topTraders = null;
  if (mode === "analyst-pro") {
    const [holdersRes, tradersRes] = await Promise.allSettled([
      cgFetch(`/onchain/networks/solana/tokens/${mintAddress}/top_holders`),
      cgFetch(`/onchain/networks/solana/tokens/${mintAddress}/top_traders`),
    ]);
    if (holdersRes.status === "fulfilled") {
      traces.push(holdersRes.value.trace);
      topHolders = holdersRes.value.data?.data?.attributes?.holders ?? null;
    } else if (holdersRes.reason?.trace) {
      traces.push(holdersRes.reason.trace);
    }
    if (tradersRes.status === "fulfilled") {
      traces.push(tradersRes.value.trace);
      topTraders = tradersRes.value.data?.data?.attributes?.traders ?? null;
    } else if (tradersRes.reason?.trace) {
      traces.push(tradersRes.reason.trace);
    }
  }

  return {
    mode,
    token: tokenData?.attributes ?? null,
    tokenInfo,
    primaryPool,
    topPools: topPools.slice(0, 6),
    candles,
    topHolders,
    topTraders,
    traces,
  };
}

/**
 * Fetches reference market price for tokenized assets (RWAs) via CoinGecko `/rwas/{id}` (Analyst+)
 * or `/simple/price` fallback for major gold/BTC/SOL benchmarks.
 */
export async function getRwaReferencePrice({ rwaId, coinId }) {
  const traces = [];
  const mode = getApiMode();

  if (mode === "analyst-pro" && rwaId) {
    try {
      const res = await cgFetch(`/rwas/${rwaId}`);
      traces.push(res.trace);
      const p = Number(res.data?.market_data?.current_price?.usd ?? res.data?.price_usd ?? 0);
      if (p > 0) return { referencePriceUsd: p, source: `/rwas/${rwaId}`, traces };
    } catch (e) {
      if (e.trace) traces.push(e.trace);
    }
  }

  if (coinId) {
    try {
      const res = await cgFetch("/simple/price", {
        ids: coinId,
        vs_currencies: "usd",
        include_24hr_change: "true",
      });
      traces.push(res.trace);
      const p = Number(res.data?.[coinId]?.usd ?? 0);
      if (p > 0) return { referencePriceUsd: p, source: `/simple/price?ids=${coinId}`, traces };
    } catch (e) {
      if (e.trace) traces.push(e.trace);
    }
  }

  return { referencePriceUsd: null, source: "manual-input", traces };
}
