import {
  SCHEDULED_EVENT_KEY,
  STATE_KEY,
  TimeboxValidationError,
  createDefaultState,
  sanitizeState,
  sanitizeStateWithReport
} from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;
export const STATE_COMMAND_MESSAGE = "timebox-state-command";

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Timebox cannot access browser storage.");
  }
}

export async function loadState({ now = Date.now() } = {}) {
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
  return state;
}

export async function saveState(nextState, { now = Date.now() } = {}) {
  requireStorage();
  const state = sanitizeState(nextState, { now });
  state.meta.updatedAt = now;
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}

export async function loadScheduledEvent() {
  requireStorage();
  const stored = await extensionApi.storage.local.get(SCHEDULED_EVENT_KEY);
  const event = stored[SCHEDULED_EVENT_KEY];
  if (
    !event ||
    typeof event !== "object" ||
    typeof event.token !== "string" ||
    !Number.isFinite(event.when) ||
    !Array.isArray(event.events)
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

function unwrapCommandResponse(response) {
  if (!response || response.ok !== true) {
    const details = response?.error;
    if (details?.name === "TimeboxValidationError" && details.errors?.length) {
      throw new TimeboxValidationError(details.errors);
    }
    throw new Error(details?.message || "Timebox background service is unavailable.");
  }
  return response;
}

export async function sendStateCommand(command) {
  if (!extensionApi?.runtime?.sendMessage) {
    throw new Error("Timebox background service is unavailable.");
  }
  const response = await extensionApi.runtime.sendMessage({
    type: STATE_COMMAND_MESSAGE,
    command
  });
  return unwrapCommandResponse(response);
}

export function requestState() {
  return sendStateCommand({ name: "get-state" });
}
