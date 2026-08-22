import { STATE_KEY, createDefaultState, sanitizeState } from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

function requireApi() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

export async function loadState() {
  requireApi();
  const stored = await extensionApi.storage.local.get(STATE_KEY);

  if (!stored[STATE_KEY]) {
    const initialState = createDefaultState();
    await extensionApi.storage.local.set({ [STATE_KEY]: initialState });
    return initialState;
  }

  const state = sanitizeState(stored[STATE_KEY]);
  return state;
}

export async function saveState(nextState) {
  requireApi();
  const state = sanitizeState(nextState);
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}

export async function updateState(update) {
  const current = await loadState();
  const next = await update(structuredClone(current));
  return saveState(next ?? current);
}
