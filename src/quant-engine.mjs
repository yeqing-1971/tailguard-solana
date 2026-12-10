/**
 * TailGuard — Pure Quantitative Execution, CLMM LP Backtester & Risk Engine
 *
 * IMPORTANT ATTRIBUTION & TRANSPARENCY NOTE:
 * Every score, price impact curve, TWAP slice schedule, RWA spread alert, and LP backtest
 * returned by this module is computed locally by TailGuard from raw CoinGecko API & Solana RPC
 * inputs. None of these computed metrics are CoinGecko API fields.
 */

export const MODEL_DISCLAIMER =
  "Computed locally by TailGuard quantitative models (not CoinGecko API fields). Informational & paper-simulation only — not financial advice.";

/**
 * Simulates exact execution price impact on both:
 *  1) Constant-Product AMM (CPMM: x * y = k, e.g. Raydium Standard AMM)
 *  2) Concentrated-Liquidity AMM (CLMM: active depth multiplier, e.g. Orca Whirlpools / Raydium CLMM)
 * Also computes an optimal TWAP slice count to stay below `maxSlippageBps`.
 */
export function simulateExecutionImpact({
  tradeSizeUsd,
  poolReserveUsd,
  feeBps = 25,
  clmmDepthMultiplier = 2.4,
  maxSlippageBps = 100,
}) {
  const size = Math.max(0, Number(tradeSizeUsd) || 0);
  const reserve = Math.max(1, Number(poolReserveUsd) || 0);
  const feeRate = Math.max(0, Number(feeBps) || 0) / 10_000;
  const activeDepthUsd = reserve * Math.max(1, Number(clmmDepthMultiplier) || 1);

  // In a balanced 50/50 CPMM pool, quote reserve R_q = poolReserveUsd / 2.
  // Net input after swap fee: dx = size * (1 - feeRate).
  // Exact CPMM price impact fraction: dx / (R_q + dx).
  const halfReserve = reserve / 2;
  const netInput = size * (1 - feeRate);
  const cpmmImpactFrac = netInput / (halfReserve + netInput);
  const cpmmImpactBps = cpmmImpactFrac * 10_000;
  const cpmmFeeUsd = size * feeRate;
  const cpmmSlippageUsd = size * cpmmImpactFrac;
  const cpmmTotalCostUsd = cpmmFeeUsd + cpmmSlippageUsd;

  // CLMM active liquidity depth around spot approximates a deeper local reserve
  // (clmmDepthMultiplier * halfReserve) until tick exhaustion (>35% of pool reserve).
  const clmmLocalHalf = activeDepthUsd / 2;
  const tickExhaustionPenalty = size > reserve * 0.2 ? 1 + (size / reserve - 0.2) * 2.5 : 1;
  const clmmImpactFrac = Math.min(
    0.95,
    (netInput / (clmmLocalHalf + netInput)) * tickExhaustionPenalty
  );
  const clmmImpactBps = clmmImpactFrac * 10_000;
  const clmmTotalCostUsd = cpmmFeeUsd + size * clmmImpactFrac;

  // Optimal TWAP slicing: find smallest N (1..48) such that per-slice CPMM impact <= maxSlippageBps
  const targetFrac = Math.max(0.0005, (Number(maxSlippageBps) || 100) / 10_000);
  // Solve (size/N)*(1-fee) / (halfReserve + (size/N)*(1-fee)) <= targetFrac
  const maxSingleSliceUsd = (targetFrac * halfReserve) / Math.max(1e-9, (1 - targetFrac) * (1 - feeRate));
  const optimalSlices =
    size === 0 ? 1 : Math.min(48, Math.max(1, Math.ceil(size / Math.max(1, maxSingleSliceUsd))));
  const sliceSizeUsd = optimalSlices > 0 ? size / optimalSlices : size;

  // Generate impact curve across 6 order sizes for visualization
  const multipliers = [0.25, 0.5, 1, 2, 4, 8];
  const curve = multipliers.map((m) => {
    const s = Math.max(100, Math.round(size * m));
    const ni = s * (1 - feeRate);
    const cpmmBps = (ni / (halfReserve + ni)) * 10_000;
    const pen = s > reserve * 0.2 ? 1 + (s / reserve - 0.2) * 2.5 : 1;
    const clmmBps = Math.min(9500, (ni / (clmmLocalHalf + ni)) * pen * 10_000);
    return {
      orderSizeUsd: s,
      cpmmImpactBps: Number(cpmmBps.toFixed(1)),
      clmmImpactBps: Number(clmmBps.toFixed(1)),
    };
  });

  let executionVerdict = "SINGLE_SWAP_OK";
  if (cpmmImpactBps > 500) executionVerdict = "CRITICAL_SLIPPAGE_AVOID_OR_SPLIT";
  else if (cpmmImpactBps > maxSlippageBps) executionVerdict = "USE_TWAP_SPLIT";

  return {
    model: "TailGuard-CPMM-CLMM-Impact-v1",
    disclaimer: MODEL_DISCLAIMER,
    inputs: { tradeSizeUsd: size, poolReserveUsd: reserve, feeBps, maxSlippageBps },
    cpmm: {
      priceImpactBps: Number(cpmmImpactBps.toFixed(2)),
      feeUsd: Number(cpmmFeeUsd.toFixed(2)),
      slippageUsd: Number(cpmmSlippageUsd.toFixed(2)),
      totalExecutionCostUsd: Number(cpmmTotalCostUsd.toFixed(2)),
      totalCostPct: size > 0 ? Number(((cpmmTotalCostUsd / size) * 100).toFixed(3)) : 0,
    },
    clmm: {
      priceImpactBps: Number(clmmImpactBps.toFixed(2)),
      totalExecutionCostUsd: Number(clmmTotalCostUsd.toFixed(2)),
      totalCostPct: size > 0 ? Number(((clmmTotalCostUsd / size) * 100).toFixed(3)) : 0,
      tickExhaustionWarning: tickExhaustionPenalty > 1,
    },
    twapPlan: {
      recommendedSlices: optimalSlices,
      sliceSizeUsd: Number(sliceSizeUsd.toFixed(2)),
      suggestedIntervalMinutes: optimalSlices <= 1 ? 0 : optimalSlices <= 6 ? 5 : 10,
      verdict: executionVerdict,
    },
    curve,
  };
}

/**
 * Exact Uniswap v3 / Orca Whirlpools / Raydium CLMM concentrated-liquidity position value
 * given initial price P0, current price P, range [Pa, Pb], and initial deposit V0.
 *
 * Math invariants:
 * - At P = P0: value = V0, impermanentLoss = 0.
 * - For P in [Pa, Pb]:
 *     x(P) = L * (1/sqrt(P) - 1/sqrt(Pb)), y(P) = L * (sqrt(P) - sqrt(Pa))
 *     V_lp(P) = x(P)*P + y(P)
 * - For P <= Pa: 100% token X (x_max = L*(1/sqrt(Pa) - 1/sqrt(Pb))), V = x_max * P
 * - For P >= Pb: 100% token Y (y_max = L*(sqrt(Pb) - sqrt(Pa))), V = y_max
 */
export function clmmPositionValue(P0, P, Pa, Pb, depositUsd) {
  const sP0 = Math.sqrt(P0);
  const sP = Math.sqrt(P);
  const sPa = Math.sqrt(Pa);
  const sPb = Math.sqrt(Pb);

  // Initial token amounts per unit L at P0 (assuming P0 inside [Pa, Pb])
  const x0Unit = 1 / sP0 - 1 / sPb;
  const y0Unit = sP0 - sPa;
  const v0Unit = x0Unit * P0 + y0Unit;
  const L = depositUsd / v0Unit;

  const x0 = L * x0Unit;
  const y0 = L * y0Unit;
  const hodlValue = x0 * P + y0;

  let lpValue;
  let inRange = false;
  if (P <= Pa) {
    const xMax = L * (1 / sPa - 1 / sPb);
    lpValue = xMax * P;
  } else if (P >= Pb) {
    const yMax = L * (sPb - sPa);
    lpValue = yMax;
  } else {
    inRange = true;
    const x = L * (1 / sP - 1 / sPb);
    const y = L * (sP - sPa);
    lpValue = x * P + y;
  }

  return { lpValue, hodlValue, inRange, L };
}

/**
 * Backtests a Concentrated Liquidity (CLMM) LP position over real CoinGecko OHLCV candles.
 */
export function backtestConcentratedLP({
  candles,
  depositUsd = 10_000,
  lowerPct = -20,
  upperPct = 25,
  feeTierBps = 25,
  poolReserveUsd = 500_000,
  fallbackDailyVolUsd = 200_000,
}) {
  if (!Array.isArray(candles) || candles.length < 2) {
    throw new Error("At least 2 OHLCV candles are required to run an LP backtest");
  }

  const V0 = Math.max(100, Number(depositUsd) || 10_000);
  const P0 = candles[0].close;
  const Pa = P0 * (1 + Math.min(-0.02, (Number(lowerPct) || -20) / 100));
  const Pb = P0 * (1 + Math.max(0.02, (Number(upperPct) || 25) / 100));
  const feeRate = Math.max(1, Number(feeTierBps) || 25) / 10_000;
  const reserve = Math.max(10_000, Number(poolReserveUsd) || 500_000);

  // Concentration capital-efficiency boost relative to full-range CPMM:
  // k_conc = 1 / (1 - sqrt(Pa / Pb)), capped conservatively at 12x to avoid unrealistic narrow-tick hype.
  const concentrationBoost = Math.min(12, 1 / Math.max(0.08, 1 - Math.sqrt(Pa / Pb)));
  const poolShare = Math.min(0.5, (V0 * concentrationBoost) / (reserve + V0 * concentrationBoost));

  let cumulativeFees = 0;
  let inRangeCandles = 0;
  let peakEquity = V0;
  let maxDrawdownPct = 0;
  const logReturns = [];
  const series = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const { lpValue, hodlValue, inRange } = clmmPositionValue(P0, c.close, Pa, Pb, V0);

    // Estimate candle fee accrual only when price is inside [Pa, Pb]
    if (i > 0) {
      const prev = candles[i - 1];
      if (prev.close > 0 && c.close > 0) {
        logReturns.push(Math.log(c.close / prev.close));
      }
      if (inRange) {
        inRangeCandles += 1;
        const candleHours = Math.max(0.25, (c.ts - prev.ts) / 3600);
        const candleVolUsd =
          c.volume > 0 ? c.volume : (fallbackDailyVolUsd / 24) * candleHours;
        cumulativeFees += candleVolUsd * feeRate * poolShare;
      }
    } else if (inRange) {
      inRangeCandles += 1;
    }

    const totalLpEquity = lpValue + cumulativeFees;
    if (totalLpEquity > peakEquity) peakEquity = totalLpEquity;
    const dd = peakEquity > 0 ? ((peakEquity - totalLpEquity) / peakEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;

    series.push({
      ts: c.ts,
      price: c.close,
      lpEquity: Number(totalLpEquity.toFixed(2)),
      lpPrincipalOnly: Number(lpValue.toFixed(2)),
      hodlEquity: Number(hodlValue.toFixed(2)),
      cumulativeFees: Number(cumulativeFees.toFixed(2)),
      inRange,
    });
  }

  const last = series[series.length - 1];
  const durationDays = Math.max(
    0.25,
    (candles[candles.length - 1].ts - candles[0].ts) / 86_400
  );
  const impermanentLossUsd = last.lpPrincipalOnly - last.hodlEquity;
  const impermanentLossPct = last.hodlEquity > 0 ? (impermanentLossUsd / last.hodlEquity) * 100 : 0;
  const netLpPnlUsd = last.lpEquity - V0;
  const netVsHodlUsd = last.lpEquity - last.hodlEquity;
  const feeAprPct = (cumulativeFees / V0) * (365 / durationDays) * 100;
  const netAprPct = (netLpPnlUsd / V0) * (365 / durationDays) * 100;

  // Annualized realized volatility from candle log returns
  let annualizedVolPct = 0;
  if (logReturns.length >= 2) {
    const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    const variance =
      logReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / (logReturns.length - 1);
    const avgStepDays = durationDays / logReturns.length;
    annualizedVolPct = Math.sqrt(variance * (365 / Math.max(1e-4, avgStepDays))) * 100;
  }

  const timeInRangePct = (inRangeCandles / candles.length) * 100;

  return {
    model: "TailGuard-CLMM-Backtest-v1",
    disclaimer: MODEL_DISCLAIMER,
    range: {
      entryPrice: P0,
      lowerPrice: Pa,
      upperPrice: Pb,
      lowerPct,
      upperPct,
      concentrationBoost: Number(concentrationBoost.toFixed(2)),
    },
    summary: {
      candlesAnalyzed: candles.length,
      durationDays: Number(durationDays.toFixed(2)),
      depositUsd: V0,
      finalPrice: last.price,
      finalLpEquityUsd: last.lpEquity,
      finalHodlEquityUsd: last.hodlEquity,
      feesEarnedUsd: Number(cumulativeFees.toFixed(2)),
      impermanentLossUsd: Number(impermanentLossUsd.toFixed(2)),
      impermanentLossPct: Number(impermanentLossPct.toFixed(2)),
      netLpPnlUsd: Number(netLpPnlUsd.toFixed(2)),
      netVsHodlUsd: Number(netVsHodlUsd.toFixed(2)),
      feeAprPct: Number(feeAprPct.toFixed(1)),
      netAprPct: Number(netAprPct.toFixed(1)),
      timeInRangePct: Number(timeInRangePct.toFixed(1)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      annualizedVolPct: Number(annualizedVolPct.toFixed(1)),
      outperformedHodl: netVsHodlUsd > 0,
    },
    series,
  };
}

/**
 * Computes Tokenized Stock / Commodity (RWA) basis spread between a Solana DEX pool price
 * and a reference CoinGecko global/RWA price.
 */
export function computeRwaParitySpread({
  assetLabel,
  solanaPoolPriceUsd,
  referencePriceUsd,
  poolReserveUsd = 0,
}) {
  const dexP = Number(solanaPoolPriceUsd) || 0;
  const refP = Number(referencePriceUsd) || 0;
  if (dexP <= 0 || refP <= 0) {
    throw new Error("Both Solana DEX price and reference price must be positive numbers");
  }

  const spreadPct = ((dexP - refP) / refP) * 100;
  const spreadBps = spreadPct * 100;
  const absBps = Math.abs(spreadBps);

  let status = "TIGHT_PARITY";
  let note = "Solana DEX price tracks reference asset tightly (< 50 bps).";
  if (absBps >= 200) {
    status = "DEPEG_EXECUTION_ALERT";
    note =
      spreadBps > 0
        ? "Solana DEX trades at a steep premium (>= 200 bps). High buyer overpay risk — wait for market makers or reduce size."
        : "Solana DEX trades at a deep discount (>= 200 bps). Potential arbitrage or liquidity-stress signal; verify mint/redeem rail.";
  } else if (absBps >= 50) {
    status = "MODERATE_BASIS_SPREAD";
    note = "Notable spread (50–200 bps), typical during off-hours equity market closure or thin Solana liquidity.";
  }

  return {
    model: "TailGuard-RWA-Parity-v1",
    disclaimer: MODEL_DISCLAIMER,
    assetLabel: assetLabel || "Tokenized Asset",
    solanaPoolPriceUsd: dexP,
    referencePriceUsd: refP,
    poolReserveUsd: Number(poolReserveUsd) || 0,
    spreadPct: Number(spreadPct.toFixed(3)),
    spreadBps: Number(spreadBps.toFixed(1)),
    direction: spreadBps > 0 ? "PREMIUM_ON_SOLANA" : spreadBps < 0 ? "DISCOUNT_ON_SOLANA" : "AT_PAR",
    status,
    note,
  };
}

/**
 * Computes an auditable 0–100 TailGuard Composite Execution Safety Score combining
 * CoinGecko API data + independent Solana JSON-RPC verification + quantitative slippage/vol metrics.
 */
export function computeCompositeRiskReport({
  pool,
  tokenInfo,
  solanaAudit,
  executionSim,
  lpBacktest,
}) {
  const flags = [];

  // 1. Authority Hygiene (0..25) — cross-verified via Solana RPC & CoinGecko Token Info
  let authorityScore = 25;
  const mintRevoked =
    solanaAudit?.verified
      ? solanaAudit.mintAuthorityRevoked
      : tokenInfo?.mint_authority === "no" || tokenInfo?.mint_authority === null;
  const freezeRevoked =
    solanaAudit?.verified
      ? solanaAudit.freezeAuthorityRevoked
      : tokenInfo?.freeze_authority === "no" || tokenInfo?.freeze_authority === null;

  if (!mintRevoked) {
    authorityScore -= 14;
    flags.push({
      severity: "HIGH",
      code: "MINT_AUTHORITY_ACTIVE",
      message: "Mint authority is NOT revoked (supply inflation / dilution risk).",
    });
  }
  if (!freezeRevoked) {
    authorityScore -= 11;
    flags.push({
      severity: "HIGH",
      code: "FREEZE_AUTHORITY_ACTIVE",
      message: "Freeze authority is active (accounts can be frozen onchain).",
    });
  }

  // 2. Liquidity Depth vs Order Size (0..25)
  const reserve = Number(pool?.reserveUsd ?? 0);
  const impactBps = Number(executionSim?.cpmm?.priceImpactBps ?? 999);
  let liquidityScore = 25;
  if (reserve < 25_000) {
    liquidityScore -= 16;
    flags.push({
      severity: "HIGH",
      code: "THIN_POOL_RESERVE",
      message: `Primary Solana pool liquidity is thin ($${Math.round(reserve).toLocaleString()}).`,
    });
  } else if (reserve < 150_000) {
    liquidityScore -= 8;
  }
  if (impactBps > 300) {
    liquidityScore -= 9;
    flags.push({
      severity: "MEDIUM",
      code: "HIGH_ORDER_IMPACT",
      message: `Simulated CPMM slippage is ${impactBps.toFixed(0)} bps — use TWAP split.`,
    });
  } else if (impactBps > 100) {
    liquidityScore -= 4;
  }
  liquidityScore = Math.max(0, liquidityScore);

  // 3. Holder Concentration (0..20) — live Solana RPC getTokenLargestAccounts or CoinGecko info
  const top10Pct =
    solanaAudit?.top10HolderPct ??
    Number(tokenInfo?.holders?.distribution_percentage?.top_10 ?? NaN);
  let concentrationScore = 20;
  if (Number.isFinite(top10Pct)) {
    if (top10Pct > 65) {
      concentrationScore = 4;
      flags.push({
        severity: "HIGH",
        code: "EXTREME_HOLDER_CONCENTRATION",
        message: `Top-10 accounts hold ${top10Pct.toFixed(1)}% of total supply (dump/centralization risk).`,
      });
    } else if (top10Pct > 40) {
      concentrationScore = 11;
      flags.push({
        severity: "MEDIUM",
        code: "ELEVATED_HOLDER_CONCENTRATION",
        message: `Top-10 accounts hold ${top10Pct.toFixed(1)}% of supply (verify LP/treasury vaults).`,
      });
    } else if (top10Pct > 25) {
      concentrationScore = 16;
    }
  } else {
    concentrationScore = 12; // neutral when unavailable
  }

  // 4. Volatility & Tail Risk (0..15)
  const annVol = Number(lpBacktest?.summary?.annualizedVolPct ?? 120);
  let volatilityScore = 15;
  if (annVol > 220) {
    volatilityScore = 4;
    flags.push({
      severity: "MEDIUM",
      code: "EXTREME_VOLATILITY",
      message: `Realized annualized volatility is ${annVol.toFixed(0)}% — tight CLMM ranges will exit quickly.`,
    });
  } else if (annVol > 120) {
    volatilityScore = 9;
  } else if (annVol > 70) {
    volatilityScore = 12;
  }

  // 5. Pool Maturity & Flow Balance (0..15)
  let maturityScore = 15;
  const ageDays = pool?.poolCreatedAt
    ? (Date.now() - Date.parse(pool.poolCreatedAt)) / 86_400_000
    : null;
  if (ageDays !== null && ageDays < 7) {
    maturityScore -= 7;
    flags.push({
      severity: "MEDIUM",
      code: "NEW_POOL_UNDER_7D",
      message: `Pool is only ${ageDays.toFixed(1)} days old — elevated rug & early-LP pull risk.`,
    });
  }
  const buys = Number(pool?.buys24h ?? 0);
  const sells = Number(pool?.sells24h ?? 0);
  if (buys + sells > 20 && sells > buys * 2.2) {
    maturityScore -= 5;
    flags.push({
      severity: "MEDIUM",
      code: "HEAVY_SELL_IMBALANCE",
      message: `24h sell count (${sells}) is >2.2x buy count (${buys}).`,
    });
  }
  maturityScore = Math.max(0, maturityScore);

  const totalScore = Math.max(
    0,
    Math.min(100, Math.round(authorityScore + liquidityScore + concentrationScore + volatilityScore + maturityScore))
  );

  let tier = "INSTITUTIONAL_GRADE";
  if (totalScore < 45) tier = "HIGH_RISK_AVOID_OR_TINY_SIZE";
  else if (totalScore < 70) tier = "MODERATE_RISK_SIZE_CAREFULLY";

  return {
    model: "TailGuard-Composite-Risk-v1",
    disclaimer: MODEL_DISCLAIMER,
    totalScore,
    tier,
    pillars: {
      authorityHygiene: { score: authorityScore, max: 25, verifiedBySolanaRpc: Boolean(solanaAudit?.verified) },
      liquidityDepth: { score: liquidityScore, max: 25, reserveUsd: reserve, cpmmImpactBps: impactBps },
      holderConcentration: { score: concentrationScore, max: 20, top10HolderPct: Number.isFinite(top10Pct) ? top10Pct : null },
      volatilityRegime: { score: volatilityScore, max: 15, annualizedVolPct: annVol },
      poolMaturityFlow: { score: maturityScore, max: 15, poolAgeDays: ageDays !== null ? Number(ageDays.toFixed(1)) : null },
    },
    flags,
  };
}
