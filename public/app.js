const state = {
  currentAnalysis: null,
  traces: [],
  connectedWallet: null,
};

const $ = (id) => document.getElementById(id);

function fmtUsd(n) {
  const num = Number(n) || 0;
  if (Math.abs(num) >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (Math.abs(num) >= 1_000) return `$${(num / 1_000).toFixed(1)}K`;
  return `$${num.toFixed(2)}`;
}

function fmtPrice(n) {
  const num = Number(n) || 0;
  if (num === 0) return "$0";
  if (num >= 1) return `$${num.toFixed(4)}`;
  if (num >= 0.001) return `$${num.toFixed(6)}`;
  return `$${num.toExponential(3)}`;
}

function addTraces(newTraces = []) {
  for (const t of newTraces) {
    state.traces.unshift({ ...t, at: new Date().toLocaleTimeString() });
  }
  state.traces = state.traces.slice(0, 60);
  $("traceCount").textContent = `${state.traces.length} calls`;
  $("traceList").innerHTML = state.traces
    .map(
      (t) => `<div class="trace-row">
        <span><strong>${t.provider}</strong> · ${t.endpoint}</span>
        <span class="muted">${t.mode} · HTTP ${t.status} · ${t.cached ? "CACHE" : `${t.ms}ms`} · ${t.at}</span>
      </div>`
    )
    .join("");
}

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadHealth() {
  try {
    const h = await fetchJson("/api/health");
    const badge = $("modeBadge");
    badge.textContent = h.hasAnalystKey
      ? "CoinGecko: Analyst/Pro Live"
      : "CoinGecko: Public Live Fallback";
    if (h.hasAnalystKey) badge.classList.add("pill-pro");
  } catch (e) {
    $("modeBadge").textContent = `Health error: ${e.message}`;
  }
}

async function loadTrendingPools() {
  $("poolRadarList").innerHTML = `<div class="empty">Fetching live Solana pools...</div>`;
  try {
    const data = await fetchJson("/api/solana/pools/trending?limit=14");
    addTraces(data.traces);
    if (!data.pools.length) {
      $("poolRadarList").innerHTML = `<div class="empty">No pools returned.</div>`;
      return;
    }
    $("poolRadarList").innerHTML = data.pools
      .map(
        (p) => `<button class="pool-item" type="button" data-mint="${p.baseMint}" data-pool="${p.poolAddress}">
          <div>
            <div class="pool-name">${p.name}</div>
            <div class="pool-sub">${p.dex} · ${fmtPrice(p.priceUsd)}</div>
          </div>
          <div class="pool-nums">
            <div>${fmtUsd(p.reserveUsd)} / ${fmtUsd(p.vol24h)}</div>
            <div class="${p.priceChange24h >= 0 ? "pos" : "neg"}">${p.priceChange24h >= 0 ? "+" : ""}${p.priceChange24h.toFixed(1)}%</div>
          </div>
        </button>`
      )
      .join("");

    document.querySelectorAll(".pool-item").forEach((el) => {
      el.addEventListener("click", () => {
        document.querySelectorAll(".pool-item").forEach((b) => b.classList.remove("active"));
        el.classList.add("active");
        $("mintInput").value = el.dataset.mint;
        runAnalysis(el.dataset.mint, el.dataset.pool);
      });
    });
  } catch (e) {
    $("poolRadarList").innerHTML = `<div class="empty">Error: ${e.message}</div>`;
  }
}

async function runAnalysis(mint, poolAddress = "") {
  const qs = new URLSearchParams({
    tradeSizeUsd: $("tradeSizeInput").value,
    lowerPct: $("lowerPctInput").value,
    upperPct: $("upperPctInput").value,
    feeBps: $("feeBpsInput").value,
    maxSlippageBps: $("maxSlippageInput").value,
  });
  if (poolAddress) qs.set("poolAddress", poolAddress);

  $("tokenTitle").textContent = "Auditing CoinGecko API + Solana Mainnet RPC...";
  $("tokenMeta").textContent = mint;

  try {
    const data = await fetchJson(`/api/analyze/${encodeURIComponent(mint)}?${qs.toString()}`);
    state.currentAnalysis = data;
    addTraces(data.traces);
    renderAnalysis(data);
  } catch (e) {
    $("tokenTitle").textContent = "Audit failed";
    $("tokenMeta").textContent = e.message;
  }
}

function renderAnalysis(d) {
  const sym = d.token?.symbol || d.tokenInfo?.symbol || d.primaryPool?.name || "Solana Token";
  const name = d.token?.name || d.tokenInfo?.name || "";
  $("tokenTitle").textContent = `${sym}${name ? ` — ${name}` : ""}`;
  $("tokenMeta").textContent = `Mint: ${d.mint} | Pool: ${d.primaryPool?.poolAddress || "N/A"} (${d.primaryPool?.dex || "N/A"}) | Spot: ${fmtPrice(d.primaryPool?.priceUsd || d.token?.price_usd)}`;

  // Composite Score
  const score = d.riskReport?.totalScore ?? 0;
  const scoreEl = $("scoreValue");
  scoreEl.textContent = `${score}/100`;
  scoreEl.style.color = score >= 70 ? "#4ade80" : score >= 45 ? "#f59e0b" : "#f87171";
  $("scoreTier").textContent = (d.riskReport?.tier || "").replace(/_/g, " ");

  // Solana RPC + CoinGecko Audit
  const rpc = d.solanaAudit || {};
  const cg = d.tokenInfo || {};
  $("rpcAuditBox").innerHTML = [
    ["Solana RPC Verified", rpc.verified ? `YES (${rpc.tokenProgram})` : "Fallback / Unverified"],
    ["Mint Authority", rpc.verified ? (rpc.mintAuthorityRevoked ? "REVOKED (Safe)" : "ACTIVE (Risk!)") : String(cg.mint_authority ?? "N/A")],
    ["Freeze Authority", rpc.verified ? (rpc.freezeAuthorityRevoked ? "REVOKED (Safe)" : "ACTIVE (Risk!)") : String(cg.freeze_authority ?? "N/A")],
    ["Top-10 Holders (RPC)", rpc.top10HolderPct != null ? `${rpc.top10HolderPct}%` : "N/A"],
    ["Primary Pool Liquidity", fmtUsd(d.primaryPool?.reserveUsd)],
    ["24h Volume / Turnover", `${fmtUsd(d.primaryPool?.vol24h)} (${(d.primaryPool?.turnoverRatio || 0).toFixed(2)}x)`],
    ["CoinGecko GT Score", cg.gt_score != null ? Number(cg.gt_score).toFixed(1) : "N/A"],
    ["24h Buys / Sells", `${d.primaryPool?.buys24h ?? 0} / ${d.primaryPool?.sells24h ?? 0}`],
  ]
    .map(([k, v]) => `<div class="kv"><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`)
    .join("");

  const flags = d.riskReport?.flags || [];
  $("riskFlagsBox").innerHTML = flags.length
    ? flags.map((f) => `<div class="flag flag-${f.severity}"><strong>[${f.severity}]</strong> ${f.message}</div>`).join("")
    : `<div class="flag" style="border-left-color:#4bcc00;background:rgba(75,204,0,0.08)">No critical execution or authority flags detected.</div>`;

  // Execution Impact & TWAP
  const ex = d.executionSim;
  if (ex) {
    $("executionBox").innerHTML = [
      ["CPMM Price Impact", `${ex.cpmm.priceImpactBps} bps (${ex.cpmm.totalCostPct}% total)`],
      ["CLMM Active Impact", `${ex.clmm.priceImpactBps} bps (${ex.clmm.totalCostPct}% total)`],
      ["Est. CPMM Loss (Slip+Fee)", fmtUsd(ex.cpmm.totalExecutionCostUsd)],
      ["TWAP Recommendation", `${ex.twapPlan.recommendedSlices} slices × ${fmtUsd(ex.twapPlan.sliceSizeUsd)}`],
    ]
      .map(([k, v]) => `<div class="kv"><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`)
      .join("");

    $("impactCurveBox").innerHTML = `<table>
      <thead><tr><th>Order Size</th><th>CPMM Impact</th><th>CLMM Impact</th></tr></thead>
      <tbody>
        ${ex.curve
          .map(
            (r) => `<tr>
              <td>${fmtUsd(r.orderSizeUsd)}</td>
              <td>${r.cpmmImpactBps} bps</td>
              <td>${r.clmmImpactBps} bps</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>`;
  } else {
    $("executionBox").innerHTML = `<div class="empty">No active Solana DEX pool found for slippage simulation.</div>`;
    $("impactCurveBox").innerHTML = "";
  }

  // CLMM LP Backtest
  const bt = d.lpBacktest;
  if (bt) {
    const s = bt.summary;
    $("lpSummaryBox").innerHTML = [
      ["LP Final Equity", `${fmtUsd(s.finalLpEquityUsd)} (${s.netLpPnlUsd >= 0 ? "+" : ""}${fmtUsd(s.netLpPnlUsd)})`],
      ["vs HODL Baseline", `${s.netVsHodlUsd >= 0 ? "+" : ""}${fmtUsd(s.netVsHodlUsd)}`],
      ["Accrued Fees (APR)", `${fmtUsd(s.feesEarnedUsd)} (${s.feeAprPct}%)`],
      ["Impermanent Loss", `${fmtUsd(s.impermanentLossUsd)} (${s.impermanentLossPct}%)`],
      ["Time-in-Range / Vol", `${s.timeInRangePct}% in range · ${s.annualizedVolPct}% vol`],
    ]
      .map(([k, v]) => `<div class="kv"><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`)
      .join("");
    drawBacktestChart(bt);
  } else {
    $("lpSummaryBox").innerHTML = `<div class="empty">Insufficient OHLCV candles returned for CLMM backtest.</div>`;
  }
}

function drawBacktestChart(bt) {
  const canvas = $("lpChart");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const series = bt.series;
  if (!series || series.length < 2) return;

  const pad = { l: 62, r: 58, t: 18, b: 26 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const eqVals = series.flatMap((p) => [p.lpEquity, p.hodlEquity]);
  const minEq = Math.min(...eqVals) * 0.985;
  const maxEq = Math.max(...eqVals) * 1.015;
  const prices = series.map((p) => p.price);
  const minP = Math.min(...prices) * 0.98;
  const maxP = Math.max(...prices) * 1.02;

  const xAt = (i) => pad.l + (i / (series.length - 1)) * plotW;
  const yEq = (v) => pad.t + plotH - ((v - minEq) / Math.max(1e-9, maxEq - minEq)) * plotH;
  const yPr = (v) => pad.t + plotH - ((v - minP) / Math.max(1e-9, maxP - minP)) * plotH;

  // Gridlines
  ctx.strokeStyle = "#1f2937";
  ctx.lineWidth = 1;
  ctx.font = "11px monospace";
  ctx.fillStyle = "#8b9bb4";
  for (let g = 0; g <= 4; g++) {
    const y = pad.t + (plotH * g) / 4;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(W - pad.r, y);
    ctx.stroke();
    const val = maxEq - ((maxEq - minEq) * g) / 4;
    ctx.fillText(fmtUsd(val), 6, y + 4);
  }

  // Highlight out-of-range zones
  for (let i = 0; i < series.length; i++) {
    if (!series[i].inRange) {
      const x = xAt(i);
      ctx.fillStyle = "rgba(239, 68, 68, 0.10)";
      ctx.fillRect(x, pad.t, Math.max(2, plotW / series.length), plotH);
    }
  }

  const drawLine = (getter, color, width = 2, yFn = yEq) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    series.forEach((pt, idx) => {
      const x = xAt(idx);
      const y = yFn(getter(pt));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  drawLine((p) => p.price, "rgba(245, 158, 11, 0.55)", 1.5, yPr);
  drawLine((p) => p.hodlEquity, "#38bdf8", 2, yEq);
  drawLine((p) => p.lpEquity, "#4bcc00", 2.4, yEq);
}

async function checkRwaSpread(ev) {
  ev.preventDefault();
  $("rwaResultBox").textContent = "Computing parity spread...";
  try {
    const payload = {
      assetLabel: $("rwaLabel").value,
      coinId: $("rwaCoinId").value.trim(),
      solanaPoolPriceUsd: Number($("rwaDexPrice").value),
      referencePriceUsd: Number($("rwaRefPrice").value),
    };
    const res = await fetchJson("/api/rwa/spread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    addTraces(res.traces);
    $("rwaResultBox").innerHTML = `
      <div><strong>${res.assetLabel}</strong> — <span class="${Math.abs(res.spreadBps) >= 200 ? "neg" : "pos"}">${res.status.replace(/_/g, " ")}</span></div>
      <div class="mono" style="margin:4px 0">
        Solana DEX: $${res.solanaPoolPriceUsd.toFixed(2)} | Ref (${res.referenceSource}): $${res.referencePriceUsd.toFixed(2)} |
        Spread: <strong>${res.spreadBps >= 0 ? "+" : ""}${res.spreadBps} bps (${res.spreadPct}%)</strong>
      </div>
      <div class="muted">${res.note}</div>
    `;
  } catch (e) {
    $("rwaResultBox").textContent = `RWA spread check failed: ${e.message}`;
  }
}

async function loadLedger() {
  try {
    const { entries } = await fetchJson("/api/paper-trades");
    if (!entries.length) {
      $("ledgerList").innerHTML = `<div class="empty">No logged paper decisions yet.</div>`;
      return;
    }
    $("ledgerList").innerHTML = entries
      .map(
        (e) => `<div class="ledger-item">
          <div>
            <strong>[${e.action}] ${e.symbol}</strong> · ${fmtUsd(e.sizeUsd)} @ ${fmtPrice(e.entryPriceUsd)}
            <div class="muted mono">Score ${e.riskScore}/100 · ${e.verdict} · ${new Date(e.createdAt).toLocaleString()}</div>
          </div>
          <button class="btn btn-sm" type="button" data-del="${e.id}">×</button>
        </div>`
      )
      .join("");
    document.querySelectorAll("[data-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetchJson(`/api/paper-trades?id=${encodeURIComponent(btn.dataset.del)}`, { method: "DELETE" });
        loadLedger();
      });
    });
  } catch (e) {
    $("ledgerList").innerHTML = `<div class="empty">Ledger error: ${e.message}</div>`;
  }
}

async function logPaperDecision(action) {
  const d = state.currentAnalysis;
  if (!d) return;
  await fetchJson("/api/paper-trades", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      symbol: d.token?.symbol || d.primaryPool?.name || "SOL-TOKEN",
      mint: d.mint,
      poolAddress: d.primaryPool?.poolAddress || "",
      entryPriceUsd: d.primaryPool?.priceUsd || d.token?.price_usd || 0,
      sizeUsd: Number($("tradeSizeInput").value) || 0,
      riskScore: d.riskReport?.totalScore || 0,
      verdict: d.executionSim?.twapPlan?.verdict || "REVIEWED",
    }),
  });
  loadLedger();
}

async function connectSolanaWallet() {
  const provider = window.solana || window.phantom?.solana;
  if (!provider) {
    alert("No Solana browser wallet detected (install Phantom or Solflare). You can still paste any Solana mint or wallet address without connecting.");
    return;
  }
  try {
    const resp = await provider.connect();
    const pubkey = resp.publicKey.toString();
    state.connectedWallet = pubkey;
    $("connectWalletBtn").textContent = `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
    const walletData = await fetchJson(`/api/wallet/${encodeURIComponent(pubkey)}`);
    addTraces(walletData.traces);
    alert(`Connected ${pubkey}\nLive Solana RPC Balance: ${walletData.solBalance} SOL (${walletData.tokenCount} SPL token accounts).`);
  } catch (e) {
    alert(`Wallet connection canceled or failed: ${e.message}`);
  }
}

// Wire events
$("mintForm").addEventListener("submit", (e) => {
  e.preventDefault();
  runAnalysis($("mintInput").value.trim());
});
$("rerunBtn").addEventListener("click", () => runAnalysis($("mintInput").value.trim()));
$("refreshPoolsBtn").addEventListener("click", loadTrendingPools);
$("rwaForm").addEventListener("submit", checkRwaSpread);
$("connectWalletBtn").addEventListener("click", connectSolanaWallet);
$("logBuyBtn").addEventListener("click", () => logPaperDecision("PAPER_BUY"));
$("logLpBtn").addEventListener("click", () => logPaperDecision("PAPER_LP"));
$("logAvoidBtn").addEventListener("click", () => logPaperDecision("AVOID"));
document.querySelectorAll(".chip").forEach((c) =>
  c.addEventListener("click", () => {
    $("mintInput").value = c.dataset.mint;
    runAnalysis(c.dataset.mint);
  })
);

// Boot
loadHealth();
loadTrendingPools();
loadLedger();
runAnalysis($("mintInput").value.trim());
