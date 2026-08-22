import {
  STATE_KEY,
  STATE_VERSION,
  createDefaultState,
  sanitizeState
} from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;
export const STATE_ACTION_MESSAGE = "one-thing:state-action";

let writeQueue = Promise.resolve();

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

export async function loadState() {
  requireStorage();

  let stored;
  try {
    stored = await extensionApi.storage.local.get(STATE_KEY);
  } catch (error) {
    throw new Error("One Thing could not read local storage.", { cause: error });
  }

  const rawState = stored[STATE_KEY];
  if (!rawState) {
    const initialState = createDefaultState();
    try {
      await extensionApi.storage.local.set({ [STATE_KEY]: initialState });
    } catch (error) {
      throw new Error("One Thing could not create local storage.", { cause: error });
    }
    return initialState;
  }

  const state = sanitizeState(rawState);
  if (rawState.version !== STATE_VERSION) {
    try {
      await extensionApi.storage.local.set({ [STATE_KEY]: state });
    } catch (error) {
      throw new Error("One Thing could not finish its data migration.", {
        cause: error
      });
    }
  }
  return state;
}

export async function saveState(nextState) {
  requireStorage();
  const state = sanitizeState(nextState);
  try {
    await extensionApi.storage.local.set({ [STATE_KEY]: state });
  } catch (error) {
    throw new Error("One Thing could not save your changes.", { cause: error });
  }
  return state;
}

export function updateState(updater, { saveUnchanged = true } = {}) {
  if (typeof updater !== "function") {
    return Promise.reject(new Error("A state update function is required."));
  }

  const operation = writeQueue
    .catch(() => undefined)
    .then(async () => {
      const current = await loadState();
      const updated = await updater(structuredClone(current));
      const next = sanitizeState(updated ?? current);
      if (!saveUnchanged && JSON.stringify(next) === JSON.stringify(current)) {
        return current;
      }
      return saveState(next);
    });
  writeQueue = operation;
  return operation;
}

export async function dispatchStateAction(action) {
  if (!extensionApi?.runtime?.sendMessage) {
    throw new Error("Browser extension messaging is unavailable.");
  }

  let response;
  try {
    response = await extensionApi.runtime.sendMessage({
      type: STATE_ACTION_MESSAGE,
      action
    });
  } catch (error) {
    throw new Error("One Thing could not reach its background service.", {
      cause: error
    });
  }

  if (!response?.ok) {
    throw new Error(response?.error || "One Thing could not apply that change.");
  }
  return sanitizeState(response.state);
}
