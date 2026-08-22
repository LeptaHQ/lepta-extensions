import {
  STATE_KEY,
  STATE_VERSION,
  assertWithinStorageLimit,
  createDefaultState,
  sanitizeState
} from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

export async function loadState() {
  requireStorage();
  const stored = await extensionApi.storage.local.get(STATE_KEY);
  const rawState = stored[STATE_KEY];

  if (!rawState) {
    const initialState = createDefaultState();
    await extensionApi.storage.local.set({ [STATE_KEY]: initialState });
    return initialState;
  }

  const state = sanitizeState(rawState);
  assertWithinStorageLimit(state);
  if (
    rawState.version !== STATE_VERSION ||
    JSON.stringify(rawState) !== JSON.stringify(state)
  ) {
    await extensionApi.storage.local.set({ [STATE_KEY]: state });
  }
  return state;
}

export async function saveState(nextState) {
  requireStorage();
  const state = sanitizeState(nextState);
  assertWithinStorageLimit(state);
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}

let updateQueue = Promise.resolve();

export function updateState(update) {
  const operation = updateQueue.then(async () => {
    const current = await loadState();
    const next = await update(structuredClone(current));
    return saveState(next ?? current);
  });

  updateQueue = operation.catch(() => undefined);
  return operation;
}

export async function getStorageUsage() {
  requireStorage();
  return extensionApi.storage.local.getBytesInUse(STATE_KEY);
}

export async function requestCommand(type, payload = {}) {
  if (!extensionApi?.runtime?.sendMessage) {
    throw new Error("Page Notes could not reach its background service.");
  }

  const response = await extensionApi.runtime.sendMessage({
    type: `page-notes:${type}`,
    ...payload
  });
  if (!response?.ok) {
    throw new Error(response?.error || "Page Notes could not complete that action.");
  }
  return response;
}
