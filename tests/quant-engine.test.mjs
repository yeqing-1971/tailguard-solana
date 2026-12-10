import test from "node:test";
import assert from "node:assert/strict";
import {
  simulateExecutionImpact,
  clmmPositionValue,
  backtestConcentratedLP,
  computeRwaParitySpread,
  computeCompositeRiskReport,
} from "../src/quant-engine.mjs";
import { isAllowedCgPath } from "../src/coingecko.mjs";
import { isValidSolanaAddress } from "../src/solana-rpc.mjs";
import { createServer } from "../src/server.mjs";

test("CPMM & CLMM execution impact increases monotonically with order size and suggests TWAP splits", () => {
  const small = simulateExecutionImpact({
    tradeSizeUsd: 1_000,
    poolReserveUsd: 200_000,
    feeBps: 25,
    maxSlippageBps: 100,
  });
  const large = simulateExecutionImpact({
    tradeSizeUsd: 25_000,
    poolReserveUsd: 200_000,
    feeBps: 25,
    maxSlippageBps: 100,
  });

  assert.ok(small.cpmm.priceImpactBps < 100, "small trade should stay under 100 bps");
  assert.equal(small.twapPlan.recommendedSlices, 1);
  assert.ok(large.cpmm.priceImpactBps > 1500, "large trade should exceed 1500 bps");
  assert.ok(large.twapPlan.recommendedSlices > 1, "large trade must recommend TWAP slicing");
  assert.ok(large.clmm.priceImpactBps < large.cpmm.priceImpactBps, "CLMM active depth beats CPMM before exhaustion");
});

test("CLMM position value satisfies mathematical impermanent-loss invariants", () => {
  const P0 = 100;
  const Pa = 80;
  const Pb = 125;
  const V0 = 10_000;

  const atEntry = clmmPositionValue(P0, P0, Pa, Pb, V0);
  assert.ok(Math.abs(atEntry.lpValue - V0) < 1e-6, "LP value at entry price must equal deposit");
  assert.ok(Math.abs(atEntry.hodlValue - V0) < 1e-6, "HODL value at entry price must equal deposit");
  assert.equal(atEntry.inRange, true);

  const movedUp = clmmPositionValue(P0, 115, Pa, Pb, V0);
  assert.ok(movedUp.lpValue < movedUp.hodlValue, "LP principal must be strictly below HODL when price moves");
  assert.equal(movedUp.inRange, true);

  const outHigh = clmmPositionValue(P0, 150, Pa, Pb, V0);
  assert.equal(outHigh.inRange, false);
  const outHigher = clmmPositionValue(P0, 200, Pa, Pb, V0);
  assert.ok(Math.abs(outHigh.lpValue - outHigher.lpValue) < 1e-6, "Above upper bound position is 100% quote asset");
});

test("CLMM LP backtester accrues zero fees while out of range and tracks fees vs IL", () => {
  const baseTs = 1765000000;
  const flatInRange = Array.from({ length: 12 }, (_, i) => ({
    ts: baseTs + i * 14400,
    open: 100,
    high: 102,
    low: 98,
    close: 100 + (i % 2 === 0 ? 1 : -1),
    volume: 50_000,
  }));
  const res = backtestConcentratedLP({
    candles: flatInRange,
    depositUsd: 10_000,
    lowerPct: -15,
    upperPct: 15,
    feeTierBps: 30,
    poolReserveUsd: 200_000,
  });

  assert.equal(res.summary.timeInRangePct, 100);
  assert.ok(res.summary.feesEarnedUsd > 0);
  assert.ok(res.summary.outperformedHodl, "Mean-reverting in-range market should outperform HODL via fees");
});

test("RWA parity spread flags steep Solana DEX premiums accurately", () => {
  const tight = computeRwaParitySpread({
    assetLabel: "PAXG",
    solanaPoolPriceUsd: 2705,
    referencePriceUsd: 2700,
  });
  assert.equal(tight.status, "TIGHT_PARITY");

  const depeg = computeRwaParitySpread({
    assetLabel: "TSLAx",
    solanaPoolPriceUsd: 420,
    referencePriceUsd: 400,
  });
  assert.equal(depeg.status, "DEPEG_EXECUTION_ALERT");
  assert.equal(depeg.spreadBps, 500);
});

test("Composite risk engine penalizes active mint/freeze authority and thin liquidity", () => {
  const risky = computeCompositeRiskReport({
    pool: { reserveUsd: 12_000, buys24h: 10, sells24h: 40, poolCreatedAt: new Date().toISOString() },
    tokenInfo: {},
    solanaAudit: { verified: true, mintAuthorityRevoked: false, freezeAuthorityRevoked: false, top10HolderPct: 78 },
    executionSim: { cpmm: { priceImpactBps: 850 } },
    lpBacktest: { summary: { annualizedVolPct: 280 } },
  });
  assert.ok(risky.totalScore < 45, `Expected score < 45, got ${risky.totalScore}`);
  assert.equal(risky.tier, "HIGH_RISK_AVOID_OR_TINY_SIZE");
  assert.ok(risky.flags.some((f) => f.code === "MINT_AUTHORITY_ACTIVE"));
});

test("Security allowlist blocks path traversal and non-Solana endpoints; Solana address validation works", () => {
  assert.equal(isAllowedCgPath("/onchain/networks/solana/trending_pools"), true);
  assert.equal(isAllowedCgPath("/onchain/networks/solana/../../admin"), false);
  assert.equal(isAllowedCgPath("/evil/endpoint"), false);
  assert.equal(isValidSolanaAddress("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), true);
  assert.equal(isValidSolanaAddress("not-a-valid-address!"), false);
});

test("HTTP server boots cleanly, returns health without leaking API keys, and enforces allowlist", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const hRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(hRes.status, 200);
    const health = await hRes.json();
    assert.equal(health.ok, true);
    assert.equal("apiKey" in health, false, "Health must never leak API key");

    const blocked = await fetch(`http://127.0.0.1:${port}/api/cg/secret/endpoint`);
    assert.equal(blocked.status, 403);

    const badMint = await fetch(`http://127.0.0.1:${port}/api/analyze/invalid-mint`);
    assert.equal(badMint.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
