import assert from "node:assert/strict";
import test from "node:test";

import {
  bigintRatio,
  buildLocalDayBoundaries,
  formatEstimatedCostUsd,
  formatTokenCountCompact,
  formatTokenCountExact,
  isPartialField,
  isUnknownField,
  msUntilNextLocalMidnight,
  parseTokenCount,
  sortAgentsByKnownTotal,
  sortModelsByKnownTotal,
} from "./agentUsage.ts";

// ── Fixtures ─────────────────────────────────────────────────────────────────

function usageField(overrides = {}) {
  return { value: null, incomplete: false, ...overrides };
}

function reportedUsage(overrides = {}) {
  return {
    inputTokens: usageField(),
    outputTokens: usageField(),
    totalTokens: usageField(),
    estimatedCostUsd: usageField(),
    ...overrides,
  };
}

function agentUsage(pubkey, totalTokensValue, overrides = {}) {
  return {
    agentPubkey: pubkey,
    usage: reportedUsage({
      totalTokens: usageField({ value: totalTokensValue }),
    }),
    buckets: [],
    models: [],
    reportCount: 0,
    hasUnknownUsage: false,
    ...overrides,
  };
}

function modelUsage(model, totalTokensValue, overrides = {}) {
  return {
    model,
    usage: reportedUsage({
      totalTokens: usageField({ value: totalTokensValue }),
    }),
    reportCount: 0,
    hasUnknownUsage: false,
    ...overrides,
  };
}

// ── buildLocalDayBoundaries ──────────────────────────────────────────────────

test("buildLocalDayBoundaries returns 8 boundaries for a 7-day window", () => {
  const now = new Date(2026, 5, 15, 14, 30, 0); // June 15, 2026, 14:30 local
  const boundaries = buildLocalDayBoundaries(7, now);
  assert.equal(boundaries.length, 8);
});

test("buildLocalDayBoundaries returns 31 boundaries for a 30-day window", () => {
  const now = new Date(2026, 5, 15, 14, 30, 0);
  const boundaries = buildLocalDayBoundaries(30, now);
  assert.equal(boundaries.length, 31);
});

test("buildLocalDayBoundaries produces strictly increasing boundaries ending at tomorrow's local midnight", () => {
  const now = new Date(2026, 5, 15, 14, 30, 0);
  const boundaries = buildLocalDayBoundaries(7, now);
  for (let i = 1; i < boundaries.length; i++) {
    assert.ok(
      boundaries[i] > boundaries[i - 1],
      `boundary ${i} must exceed boundary ${i - 1}`,
    );
  }
  const tomorrowMidnight = new Date(2026, 5, 16, 0, 0, 0, 0);
  assert.equal(
    boundaries.at(-1),
    Math.floor(tomorrowMidnight.getTime() / 1000),
  );
});

test("buildLocalDayBoundaries is independent of time-of-day within the reference day", () => {
  const morning = buildLocalDayBoundaries(7, new Date(2026, 5, 15, 0, 0, 1));
  const night = buildLocalDayBoundaries(7, new Date(2026, 5, 15, 23, 59, 59));
  assert.deepEqual(morning, night);
});

// ── msUntilNextLocalMidnight ─────────────────────────────────────────────────

test("msUntilNextLocalMidnight returns the exact gap to the next local midnight", () => {
  const now = new Date(2026, 5, 15, 23, 0, 0, 0);
  const ms = msUntilNextLocalMidnight(now);
  assert.equal(ms, 60 * 60 * 1000);
});

test("msUntilNextLocalMidnight is always positive, even called exactly at midnight", () => {
  const now = new Date(2026, 5, 15, 0, 0, 0, 0);
  const ms = msUntilNextLocalMidnight(now);
  assert.equal(ms, 24 * 60 * 60 * 1000);
});

// ── parseTokenCount ──────────────────────────────────────────────────────────

test("parseTokenCount parses a plain decimal string to bigint", () => {
  assert.equal(parseTokenCount("12345"), 12345n);
});

test("parseTokenCount preserves u64::MAX precision beyond Number.MAX_SAFE_INTEGER", () => {
  assert.equal(parseTokenCount("18446744073709551615"), 18446744073709551615n);
});

test("parseTokenCount returns null for null input", () => {
  assert.equal(parseTokenCount(null), null);
});

test("parseTokenCount fails closed on malformed wire data instead of throwing", () => {
  for (const malformed of ["", "-1", "1.5", "abc", "1e10", " 1", "1 "]) {
    assert.equal(
      parseTokenCount(malformed),
      null,
      `expected null for ${JSON.stringify(malformed)}`,
    );
  }
});

test("parseTokenCount accepts zero", () => {
  assert.equal(parseTokenCount("0"), 0n);
});

// ── formatTokenCountCompact / formatTokenCountExact ─────────────────────────

test("formatTokenCountCompact abbreviates thousands/millions/billions", () => {
  assert.equal(formatTokenCountCompact(999n), "999");
  assert.equal(formatTokenCountCompact(1_234n), "1.2K");
  assert.equal(formatTokenCountCompact(1_000_000n), "1M");
  assert.equal(formatTokenCountCompact(1_500_000_000n), "1.5B");
});

test("formatTokenCountCompact handles negative magnitudes symmetrically", () => {
  assert.equal(formatTokenCountCompact(-1_234n), "-1.2K");
});

test("formatTokenCountExact renders full grouped digits, never abbreviated", () => {
  assert.equal(formatTokenCountExact(1_234_567n), "1,234,567");
  assert.equal(formatTokenCountExact(0n), "0");
});

// ── formatEstimatedCostUsd ───────────────────────────────────────────────────

test("formatEstimatedCostUsd renders two-decimal USD currency", () => {
  assert.equal(formatEstimatedCostUsd(1.5), "$1.50");
  assert.equal(formatEstimatedCostUsd(0), "$0.00");
});

// ── bigintRatio ──────────────────────────────────────────────────────────────

test("bigintRatio computes a bounded ratio without losing bigint precision on large magnitudes", () => {
  const whole = 18_446_744_073_709_551_614n; // largest even value near u64::MAX
  assert.equal(bigintRatio(whole / 2n, whole), 0.5);
});

test("bigintRatio returns 0 for a zero or negative whole (divide-by-zero guard)", () => {
  assert.equal(bigintRatio(5n, 0n), 0);
  assert.equal(bigintRatio(5n, -10n), 0);
});

test("bigintRatio clamps part to [0, whole]", () => {
  assert.equal(bigintRatio(-5n, 100n), 0);
  assert.equal(bigintRatio(200n, 100n), 1);
});

// ── sortAgentsByKnownTotal / sortModelsByKnownTotal ─────────────────────────

test("sortAgentsByKnownTotal ranks known totals descending", () => {
  const agents = [
    agentUsage("a1", "100"),
    agentUsage("a2", "300"),
    agentUsage("a3", "200"),
  ];
  const sorted = sortAgentsByKnownTotal(agents);
  assert.deepEqual(
    sorted.map((a) => a.agentPubkey),
    ["a2", "a3", "a1"],
  );
});

test("sortAgentsByKnownTotal lists unknown-total agents after all known-total agents, never interleaved", () => {
  const agents = [
    agentUsage("unknown-b", null),
    agentUsage("known", "50"),
    agentUsage("unknown-a", null),
  ];
  const sorted = sortAgentsByKnownTotal(agents);
  assert.equal(sorted[0].agentPubkey, "known");
  // Unknown-total agents tiebreak by normalized pubkey.
  assert.deepEqual(
    sorted.slice(1).map((a) => a.agentPubkey),
    ["unknown-a", "unknown-b"],
  );
});

test("sortAgentsByKnownTotal tiebreaks equal known totals by pubkey", () => {
  const agents = [agentUsage("b", "100"), agentUsage("a", "100")];
  const sorted = sortAgentsByKnownTotal(agents);
  assert.deepEqual(
    sorted.map((a) => a.agentPubkey),
    ["a", "b"],
  );
});

test("sortModelsByKnownTotal sorts null model ('Unknown model') last among ties", () => {
  const models = [
    modelUsage(null, "100"),
    modelUsage("gpt-4", "100"),
    modelUsage("claude", "100"),
  ];
  const sorted = sortModelsByKnownTotal(models);
  assert.deepEqual(
    sorted.map((m) => m.model),
    ["claude", "gpt-4", null],
  );
});

// ── isPartialField / isUnknownField ──────────────────────────────────────────

test("isPartialField is true only for a known value flagged incomplete", () => {
  assert.equal(
    isPartialField(usageField({ value: "10", incomplete: true })),
    true,
  );
  assert.equal(
    isPartialField(usageField({ value: "10", incomplete: false })),
    false,
  );
  assert.equal(
    isPartialField(usageField({ value: null, incomplete: true })),
    false,
  );
});

test("isUnknownField is true only when there is no known value at all", () => {
  assert.equal(isUnknownField(usageField({ value: null })), true);
  assert.equal(isUnknownField(usageField({ value: "0" })), false);
});
