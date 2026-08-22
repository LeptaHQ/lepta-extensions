(function initializeLinkScrubState(root) {
"use strict";

const {
  MAX_CUSTOM_PARAMETERS,
  MAX_EXCLUDED_HOSTNAMES,
  isBuiltInTrackingParameter,
  normalizeHostname,
  normalizeParameterName
} = root.LinkScrubCore ?? {};

if (!root.LinkScrubCore) {
  throw new Error("Link Scrub state requires its core runtime.");
}

const STATE_KEY = "linkScrubState";
const STATS_KEY = "linkScrubStats";
const STATE_VERSION = 1;

function firstBoolean(values, fallback) {
  return values.find((value) => typeof value === "boolean") ?? fallback;
}

function firstArray(values) {
  return values.find(Array.isArray) ?? [];
}

function sanitizeCount(value) {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value));
}

function sanitizeTimestamp(value) {
  return Number.isFinite(value) &&
    value > 0 &&
    value <= 8_640_000_000_000_000
    ? Math.floor(value)
    : null;
}

function sanitizeUniqueList(values, normalize, limit, include = () => true) {
  const entries = [];
  const seen = new Set();

  for (const rawValue of values.slice(0, limit * 2)) {
    let value;
    try {
      value = normalize(rawValue);
    } catch {
      continue;
    }

    const key = value.toLowerCase();
    if (!seen.has(key) && include(value)) {
      seen.add(key);
      entries.push(value);
      if (entries.length === limit) {
        break;
      }
    }
  }

  return entries;
}

function createDefaultStats() {
  return {
    totalParametersRemoved: 0,
    linksCleaned: 0,
    addressesCleaned: 0,
    lastCleanedAt: null
  };
}

function createDefaultState() {
  return {
    version: STATE_VERSION,
    enabled: true,
    cleanPageLinks: true,
    cleanAddressBar: true,
    showBadge: true,
    customParameters: [],
    excludedHostnames: [],
    stats: createDefaultStats()
  };
}

function sanitizeStats(value) {
  const stats = value && typeof value === "object" ? value : {};
  return {
    totalParametersRemoved: sanitizeCount(
      stats.totalParametersRemoved ?? stats.totalRemoved
    ),
    linksCleaned: sanitizeCount(stats.linksCleaned),
    addressesCleaned: sanitizeCount(stats.addressesCleaned),
    lastCleanedAt: sanitizeTimestamp(stats.lastCleanedAt)
  };
}

function sanitizeState(value) {
  const state = createDefaultState();
  const settings =
    value?.settings && typeof value.settings === "object" ? value.settings : {};

  state.enabled = firstBoolean(
    [value?.enabled, value?.masterEnabled, settings.enabled],
    state.enabled
  );
  state.cleanPageLinks = firstBoolean(
    [value?.cleanPageLinks, value?.cleanLinks, settings.cleanPageLinks],
    state.cleanPageLinks
  );
  state.cleanAddressBar = firstBoolean(
    [value?.cleanAddressBar, value?.cleanAddress, settings.cleanAddressBar],
    state.cleanAddressBar
  );
  state.showBadge = firstBoolean(
    [value?.showBadge, value?.badgeEnabled, settings.showBadge],
    state.showBadge
  );

  const customParameters = firstArray([
    value?.customParameters,
    value?.customTrackingParameters,
    value?.customParams,
    settings.customParameters
  ]);
  state.customParameters = sanitizeUniqueList(
    customParameters,
    normalizeParameterName,
    MAX_CUSTOM_PARAMETERS,
    (name) => !isBuiltInTrackingParameter(name)
  );

  const excludedHostnames = firstArray([
    value?.excludedHostnames,
    value?.excludedSites,
    settings.excludedHostnames
  ]);
  state.excludedHostnames = sanitizeUniqueList(
    excludedHostnames,
    normalizeHostname,
    MAX_EXCLUDED_HOSTNAMES
  );

  const stats =
    value?.stats && typeof value.stats === "object" ? value.stats : {};
  state.stats = sanitizeStats({
    totalParametersRemoved:
      stats.totalParametersRemoved ??
      stats.totalRemoved ??
      value?.totalParametersRemoved ??
      value?.totalRemoved,
    linksCleaned: stats.linksCleaned ?? value?.linksCleaned,
    addressesCleaned: stats.addressesCleaned ?? value?.addressesCleaned,
    lastCleanedAt: stats.lastCleanedAt ?? value?.lastCleanedAt
  });

  return state;
}

function createSettingsRecord(value) {
  const state = sanitizeState(value);
  return {
    version: state.version,
    enabled: state.enabled,
    cleanPageLinks: state.cleanPageLinks,
    cleanAddressBar: state.cleanAddressBar,
    showBadge: state.showBadge,
    customParameters: state.customParameters,
    excludedHostnames: state.excludedHostnames
  };
}

function safeAdd(left, right) {
  return Math.min(Number.MAX_SAFE_INTEGER, left + right);
}

function applyCleanupStatsDelta(value, delta, now = Date.now()) {
  const stats = sanitizeStats(value);
  const parameterCount = sanitizeCount(delta?.parameterCount);
  const linksCleaned = sanitizeCount(delta?.linksCleaned);
  const addressesCleaned = sanitizeCount(delta?.addressesCleaned);

  stats.totalParametersRemoved = safeAdd(
    stats.totalParametersRemoved,
    parameterCount
  );
  stats.linksCleaned = safeAdd(stats.linksCleaned, linksCleaned);
  stats.addressesCleaned = safeAdd(
    stats.addressesCleaned,
    addressesCleaned
  );

  if (parameterCount || linksCleaned || addressesCleaned) {
    stats.lastCleanedAt = sanitizeTimestamp(now);
  }

  return stats;
}

function applyCleanupDelta(value, delta, now = Date.now()) {
  const state = sanitizeState(value);
  state.stats = applyCleanupStatsDelta(state.stats, delta, now);
  return state;
}

function restoreDefaultSettings(value) {
  const current = sanitizeState(value);
  const defaults = createDefaultState();
  defaults.stats = current.stats;
  return defaults;
}

function clearCleanupStats(value) {
  const state = sanitizeState(value);
  state.stats = createDefaultStats();
  return state;
}

function getSettingsFingerprint(value) {
  const state = sanitizeState(value);
  return JSON.stringify({
    enabled: state.enabled,
    cleanPageLinks: state.cleanPageLinks,
    cleanAddressBar: state.cleanAddressBar,
    showBadge: state.showBadge,
    customParameters: state.customParameters,
    excludedHostnames: state.excludedHostnames
  });
}

root.LinkScrubState = Object.freeze({
  STATE_KEY,
  STATS_KEY,
  STATE_VERSION,
  applyCleanupDelta,
  applyCleanupStatsDelta,
  clearCleanupStats,
  createDefaultState,
  createDefaultStats,
  createSettingsRecord,
  getSettingsFingerprint,
  restoreDefaultSettings,
  sanitizeState,
  sanitizeStats
});
})(globalThis);
