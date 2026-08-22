import "./core-runtime.js";
import "./state-runtime.js";

if (!globalThis.LinkScrubState) {
  throw new Error("Link Scrub state failed to initialize.");
}

export const {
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
} = globalThis.LinkScrubState;
