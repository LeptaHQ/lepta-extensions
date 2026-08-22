import assert from "node:assert/strict";
import test from "node:test";

import {
  STATE_VERSION,
  applyCleanupDelta,
  clearCleanupStats,
  createDefaultState,
  createSettingsRecord,
  restoreDefaultSettings,
  sanitizeState
} from "../lib/state.js";

test("creates independent, enabled default state", () => {
  const first = createDefaultState();
  const second = createDefaultState();

  assert.equal(first.version, STATE_VERSION);
  assert.equal(first.enabled, true);
  assert.equal(first.cleanPageLinks, true);
  assert.equal(first.cleanAddressBar, true);
  assert.equal(first.showBadge, true);
  first.customParameters.push("click_id");
  assert.deepEqual(second.customParameters, []);
});

test("sanitizes partial state and deduplicates normalized lists", () => {
  const state = sanitizeState({
    enabled: false,
    cleanPageLinks: false,
    cleanAddressBar: "no",
    customParameters: [
      " Click_ID ",
      "click_id",
      "fbclid",
      "bad&name",
      "partner"
    ],
    excludedHostnames: [
      "https://www.Example.com/path",
      "example.com",
      "*.news.example.org",
      "bad host"
    ],
    stats: {
      totalParametersRemoved: 18.9,
      linksCleaned: -2,
      addressesCleaned: 3,
      lastCleanedAt: Number.MAX_VALUE
    }
  });

  assert.equal(state.enabled, false);
  assert.equal(state.cleanPageLinks, false);
  assert.equal(state.cleanAddressBar, true);
  assert.deepEqual(state.customParameters, ["click_id", "partner"]);
  assert.deepEqual(state.excludedHostnames, [
    "example.com",
    "news.example.org"
  ]);
  assert.deepEqual(state.stats, {
    totalParametersRemoved: 18,
    linksCleaned: 0,
    addressesCleaned: 3,
    lastCleanedAt: null
  });
});

test("migrates legacy and nested partial settings", () => {
  const state = sanitizeState({
    masterEnabled: false,
    cleanLinks: false,
    cleanAddress: false,
    badgeEnabled: false,
    customParams: ["affiliate_token"],
    excludedSites: ["store.example"],
    totalRemoved: 9,
    linksCleaned: 4,
    settings: {
      enabled: true
    }
  });

  assert.equal(state.enabled, false);
  assert.equal(state.cleanPageLinks, false);
  assert.equal(state.cleanAddressBar, false);
  assert.equal(state.showBadge, false);
  assert.deepEqual(state.customParameters, ["affiliate_token"]);
  assert.deepEqual(state.excludedHostnames, ["store.example"]);
  assert.equal(state.stats.totalParametersRemoved, 9);
  assert.equal(state.stats.linksCleaned, 4);
});

test("applies cleanup totals without exceeding safe integer bounds", () => {
  const state = createDefaultState();
  state.stats.totalParametersRemoved = Number.MAX_SAFE_INTEGER - 1;

  const updated = applyCleanupDelta(
    state,
    {
      parameterCount: 8,
      linksCleaned: 2,
      addressesCleaned: 1
    },
    50_000
  );

  assert.equal(updated.stats.totalParametersRemoved, Number.MAX_SAFE_INTEGER);
  assert.equal(updated.stats.linksCleaned, 2);
  assert.equal(updated.stats.addressesCleaned, 1);
  assert.equal(updated.stats.lastCleanedAt, 50_000);
});

test("restores settings without erasing stats and clears stats independently", () => {
  const state = sanitizeState({
    enabled: false,
    cleanLinks: false,
    customParameters: ["partner"],
    excludedHostnames: ["example.com"],
    stats: {
      totalParametersRemoved: 12,
      linksCleaned: 5,
      addressesCleaned: 2,
      lastCleanedAt: 90
    }
  });

  const restored = restoreDefaultSettings(state);
  assert.equal(restored.enabled, true);
  assert.deepEqual(restored.customParameters, []);
  assert.deepEqual(restored.excludedHostnames, []);
  assert.equal(restored.stats.totalParametersRemoved, 12);

  const cleared = clearCleanupStats(restored);
  assert.deepEqual(cleared.stats, {
    totalParametersRemoved: 0,
    linksCleaned: 0,
    addressesCleaned: 0,
    lastCleanedAt: null
  });
});

test("serializes settings without coupling cleanup totals to the same record", () => {
  const state = createDefaultState();
  state.customParameters = ["partner_id"];
  state.stats.totalParametersRemoved = 44;

  assert.deepEqual(createSettingsRecord(state), {
    version: STATE_VERSION,
    enabled: true,
    cleanPageLinks: true,
    cleanAddressBar: true,
    showBadge: true,
    customParameters: ["partner_id"],
    excludedHostnames: []
  });
});
