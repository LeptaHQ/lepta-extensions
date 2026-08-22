import {
  SCHEDULED_EVENT_KEY,
  STATE_KEY,
  applyMaintenance,
  createDefaultState,
  sanitizeState,
  sanitizeStateWithReport
} from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

let updateQueue = Promise.resolve();

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Timebox cannot access browser storage.");
  }
}

export async function loadState({ maintain = false, now = Date.now() } = {}) {
  requireStorage();
  const stored = await extensionApi.storage.local.get(STATE_KEY);
  if (!stored[STATE_KEY]) {
    const initialState = createDefaultState(now);
    await extensionApi.storage.local.set({ [STATE_KEY]: initialState });
    return initialState;
  }

  const { state, warnings } = sanitizeStateWithReport(stored[STATE_KEY], { now });
  if (warnings.length) {
    console.warn("Timebox repaired stored data.", warnings);
  }
  if (!maintain) {
    return state;
  }
  const maintained = applyMaintenance(state, now).state;
  if (JSON.stringify(maintained) !== JSON.stringify(stored[STATE_KEY])) {
    await extensionApi.storage.local.set({ [STATE_KEY]: maintained });
  }
  return maintained;
}

export async function saveState(nextState, { now = Date.now() } = {}) {
  requireStorage();
  const state = sanitizeState(nextState, { now });
  state.meta.updatedAt = now;
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}

export function updateState(update, options = {}) {
  const operation = updateQueue.then(async () => {
    const current = await loadState(options);
    const draft = structuredClone(current);
    const result = await update(draft);
    return saveState(result ?? draft, options);
  });
  updateQueue = operation.catch(() => undefined);
  return operation;
}

export async function loadScheduledEvent() {
  requireStorage();
  const stored = await extensionApi.storage.local.get(SCHEDULED_EVENT_KEY);
  const event = stored[SCHEDULED_EVENT_KEY];
  if (
    !event ||
    typeof event !== "object" ||
    typeof event.kind !== "string" ||
    !Number.isFinite(event.when)
  ) {
    return null;
  }
  return event;
}

export async function saveScheduledEvent(event) {
  requireStorage();
  if (!event) {
    await extensionApi.storage.local.remove(SCHEDULED_EVENT_KEY);
    return null;
  }
  await extensionApi.storage.local.set({ [SCHEDULED_EVENT_KEY]: event });
  return event;
}
