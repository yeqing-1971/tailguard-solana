/**
 * TailGuard — Direct Solana Mainnet JSON-RPC Independent Verifier
 *
 * Independently cross-checks CoinGecko security metadata against live Solana chain state:
 * - getAccountInfo (jsonParsed): verifies mintAuthority, freezeAuthority, Token vs Token-2022
 * - getTokenSupply: exact live circulating supply & decimals
 * - getTokenLargestAccounts: live Top-10 and Top-20 holder concentration (%)
 * - getBalance / getTokenAccountsByOwner: live wallet holdings lookup
 */

const DEFAULT_SOLANA_RPC = "https://api.mainnet-beta.solana.com";
const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const rpcCache = new Map();
const RPC_TTL_MS = 60_000;

export function isValidSolanaAddress(address) {
  return typeof address === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim());
}

async function solanaRpcCall(method, params, opts = {}) {
  const rpcUrl = opts.rpcUrl ?? process.env.SOLANA_RPC_URL ?? DEFAULT_SOLANA_RPC;
  const cacheKey = `${rpcUrl}:${method}:${JSON.stringify(params)}`;
  const cached = rpcCache.get(cacheKey);
  if (!opts.fresh && cached && Date.now() - cached.at < RPC_TTL_MS) {
    return {
      result: cached.result,
      trace: {
        provider: "Solana JSON-RPC",
        endpoint: method,
        mode: "mainnet-beta",
        cached: true,
        status: 200,
        ms: 0,
      },
    };
  }

  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000);

  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "TailGuard-Solana-Risk-Engine/1.0",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    const ms = Date.now() - t0;
    const json = await res.json();
    if (!res.ok || json.error) {
      const err = new Error(
        `Solana RPC ${method} error: ${json?.error?.message || `HTTP ${res.status}`}`
      );
      err.trace = {
        provider: "Solana JSON-RPC",
        endpoint: method,
        mode: "mainnet-beta",
        cached: false,
        status: res.status,
        ms,
      };
      throw err;
    }

    rpcCache.set(cacheKey, { result: json.result, at: Date.now() });
    return {
      result: json.result,
      trace: {
        provider: "Solana JSON-RPC",
        endpoint: method,
        mode: "mainnet-beta",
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
 * Independently audits any Solana SPL / Token-2022 mint directly from onchain state.
 */
export async function auditSolanaMintOnchain(mintAddress, opts = {}) {
  if (!isValidSolanaAddress(mintAddress)) {
    return {
      verified: false,
      error: "Invalid Solana base58 mint address",
      traces: [],
    };
  }

  const traces = [];
  const [acctRes, supplyRes, largestRes] = await Promise.allSettled([
    solanaRpcCall("getAccountInfo", [mintAddress, { encoding: "jsonParsed" }], opts),
    solanaRpcCall("getTokenSupply", [mintAddress], opts),
    solanaRpcCall("getTokenLargestAccounts", [mintAddress], opts),
  ]);

  let mintAuthority = null;
  let freezeAuthority = null;
  let decimals = null;
  let tokenProgram = "Unknown";
  let extensions = [];
  let isInitialized = false;

  if (acctRes.status === "fulfilled") {
    traces.push(acctRes.value.trace);
    const val = acctRes.value.result?.value;
    if (val) {
      const owner = val.owner;
      tokenProgram =
        owner === TOKEN_2022_PROGRAM
          ? "Token-2022"
          : owner === SPL_TOKEN_PROGRAM
          ? "SPL Token"
          : owner;
      const info = val.data?.parsed?.info ?? {};
      mintAuthority = info.mintAuthority ?? null;
      freezeAuthority = info.freezeAuthority ?? null;
      decimals = info.decimals ?? null;
      isInitialized = Boolean(info.isInitialized);
      if (Array.isArray(info.extensions)) {
        extensions = info.extensions.map((ext) => ext.extension).filter(Boolean);
      }
    }
  } else if (acctRes.reason?.trace) {
    traces.push(acctRes.reason.trace);
  }

  let totalSupplyUi = 0;
  if (supplyRes.status === "fulfilled") {
    traces.push(supplyRes.value.trace);
    const sv = supplyRes.value.result?.value;
    totalSupplyUi = Number(sv?.uiAmount ?? sv?.uiAmountString ?? 0) || 0;
    if (decimals === null && sv?.decimals !== undefined) decimals = sv.decimals;
  } else if (supplyRes.reason?.trace) {
    traces.push(supplyRes.reason.trace);
  }

  let top10Pct = null;
  let top20Pct = null;
  let largestAccounts = [];
  if (largestRes.status === "fulfilled") {
    traces.push(largestRes.value.trace);
    const list = largestRes.value.result?.value ?? [];
    largestAccounts = list.map((acc) => {
      const ui = Number(acc.uiAmount ?? acc.uiAmountString ?? 0) || 0;
      const pct = totalSupplyUi > 0 ? (ui / totalSupplyUi) * 100 : 0;
      return {
        address: acc.address,
        uiAmount: ui,
        pctOfSupply: Number(pct.toFixed(2)),
      };
    });
    if (totalSupplyUi > 0 && largestAccounts.length > 0) {
      top10Pct = Number(
        largestAccounts
          .slice(0, 10)
          .reduce((sum, a) => sum + a.pctOfSupply, 0)
          .toFixed(2)
      );
      top20Pct = Number(
        largestAccounts
          .slice(0, 20)
          .reduce((sum, a) => sum + a.pctOfSupply, 0)
          .toFixed(2)
      );
    }
  } else if (largestRes.reason?.trace) {
    traces.push(largestRes.reason.trace);
  }

  return {
    verified: acctRes.status === "fulfilled" && Boolean(acctRes.value.result?.value),
    mintAddress,
    tokenProgram,
    isInitialized,
    decimals,
    totalSupplyUi,
    mintAuthority,
    mintAuthorityRevoked: mintAuthority === null,
    freezeAuthority,
    freezeAuthorityRevoked: freezeAuthority === null,
    extensions,
    top10HolderPct: top10Pct,
    top20HolderPct: top20Pct,
    largestAccounts: largestAccounts.slice(0, 10),
    traces,
  };
}

/**
 * Reads native SOL balance + non-zero SPL token accounts for a Solana wallet.
 */
export async function inspectSolanaWalletRpc(walletAddress, opts = {}) {
  if (!isValidSolanaAddress(walletAddress)) {
    throw new Error("Invalid Solana wallet address");
  }
  const traces = [];
  const [balRes, tokRes] = await Promise.allSettled([
    solanaRpcCall("getBalance", [walletAddress], opts),
    solanaRpcCall(
      "getTokenAccountsByOwner",
      [walletAddress, { programId: SPL_TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
      opts
    ),
  ]);

  let solBalance = 0;
  if (balRes.status === "fulfilled") {
    traces.push(balRes.value.trace);
    solBalance = Number(balRes.value.result?.value ?? 0) / 1e9;
  }

  let tokenHoldings = [];
  if (tokRes.status === "fulfilled") {
    traces.push(tokRes.value.trace);
    const items = tokRes.value.result?.value ?? [];
    tokenHoldings = items
      .map((it) => {
        const info = it.account?.data?.parsed?.info;
        const ui = Number(info?.tokenAmount?.uiAmount ?? 0);
        return {
          mint: info?.mint,
          uiAmount: ui,
          decimals: info?.tokenAmount?.decimals ?? 0,
        };
      })
      .filter((x) => x.mint && x.uiAmount > 0)
      .slice(0, 25);
  }

  return {
    walletAddress,
    solBalance: Number(solBalance.toFixed(6)),
    tokenCount: tokenHoldings.length,
    tokenHoldings,
    traces,
  };
}
