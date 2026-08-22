import { STATE_KEY, createDefaultState, sanitizeState } from "./config.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

export async function loadState() {
  requireStorage();
  const stored = await extensionApi.storage.local.get(STATE_KEY);
  if (!stored[STATE_KEY]) {
    const initialState = createDefaultState();
    await extensionApi.storage.local.set({ [STATE_KEY]: initialState });
    return initialState;
  }
  return sanitizeState(stored[STATE_KEY]);
}

export async function saveState(nextState) {
  requireStorage();
  const state = sanitizeState(nextState);
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}
