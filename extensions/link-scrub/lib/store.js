import {
  STATE_KEY,
  STATS_KEY,
  createDefaultState,
  createSettingsRecord,
  sanitizeState,
  sanitizeStats
} from "./state.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

export async function loadState() {
  requireStorage();
  const stored = await extensionApi.storage.local.get([STATE_KEY, STATS_KEY]);
  const settingsState = stored[STATE_KEY]
    ? sanitizeState(stored[STATE_KEY])
    : createDefaultState();
  const stats = Object.hasOwn(stored, STATS_KEY)
    ? sanitizeStats(stored[STATS_KEY])
    : settingsState.stats;
  const state = {
    ...settingsState,
    stats
  };
  return state;
}

export async function saveState(nextState) {
  requireStorage();
  const state = sanitizeState(nextState);
  await extensionApi.storage.local.set({
    [STATE_KEY]: createSettingsRecord(state)
  });
  const stored = await extensionApi.storage.local.get(STATS_KEY);
  if (Object.hasOwn(stored, STATS_KEY)) {
    state.stats = sanitizeStats(stored[STATS_KEY]);
  }
  return state;
}

export async function saveStats(nextStats) {
  requireStorage();
  const stats = sanitizeStats(nextStats);
  await extensionApi.storage.local.set({ [STATS_KEY]: stats });
  return stats;
}

export async function updateStats(update) {
  requireStorage();
  const stored = await extensionApi.storage.local.get(STATS_KEY);
  const current = sanitizeStats(stored[STATS_KEY]);
  const next = await update(structuredClone(current));
  return saveStats(next ?? current);
}
