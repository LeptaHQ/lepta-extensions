import {
  DEFAULT_STORAGE_QUOTA_BYTES,
  MAX_ITEMS,
  STATE_KEY,
  appendContextReceipt,
  applyAutoArchive,
  assertStateCanGrow,
  createCapture,
  createDefaultState,
  estimateStateBytes,
  getRetentionSummary,
  getStorageHealth,
  isDuplicateContextEvent,
  mergeImportedData,
  normalizeTags,
  parseImportData,
  sanitizeSettings,
  sanitizeState,
  updateCapture
} from "./core.js";

export const extensionApi = globalThis.browser ?? globalThis.chrome;

let mutationQueue = Promise.resolve();

function requireStorage() {
  if (!extensionApi?.storage?.local) {
    throw new Error("Browser extension storage is unavailable.");
  }
}

function clone(value) {
  return structuredClone(value);
}

function getQuotaBytes() {
  return Number.isFinite(extensionApi?.storage?.local?.QUOTA_BYTES)
    ? extensionApi.storage.local.QUOTA_BYTES
    : DEFAULT_STORAGE_QUOTA_BYTES;
}

function assertMutationCanFit(nextState, previousState) {
  return assertStateCanGrow(
    nextState,
    estimateStateBytes(previousState),
    getQuotaBytes()
  );
}

export async function loadState({ repair = true } = {}) {
  requireStorage();
  const stored = await extensionApi.storage.local.get(STATE_KEY);
  const hasStoredState = Boolean(stored[STATE_KEY]);
  const rawState = hasStoredState ? stored[STATE_KEY] : createDefaultState();
  const state = sanitizeState(rawState);

  if (
    repair &&
    (!hasStoredState || JSON.stringify(rawState) !== JSON.stringify(state))
  ) {
    await extensionApi.storage.local.set({ [STATE_KEY]: state });
  }

  return state;
}

export async function saveState(nextState) {
  requireStorage();
  const state = sanitizeState(nextState);
  await extensionApi.storage.local.set({ [STATE_KEY]: state });
  return state;
}

function queueMutation(operation) {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export function mutateState(mutator) {
  return queueMutation(async () => {
    const current = await loadState({ repair: false });
    const draft = clone(current);
    const result = await mutator(draft, current);
    const state = await saveState(draft);
    return { state, result };
  });
}

export async function initializeStore() {
  const retention = await runRetention();
  return retention.state;
}

export function createStoredItem(
  rawInput,
  { contextFingerprint = "", now = Date.now() } = {}
) {
  return mutateState((draft, current) => {
    if (
      contextFingerprint &&
      isDuplicateContextEvent(
        draft.recentContextEvents,
        contextFingerprint,
        now
      )
    ) {
      return {
        duplicate: true,
        item: null,
        archivedCount: applyAutoArchive(draft, now)
      };
    }

    if (draft.items.length >= MAX_ITEMS) {
      throw new Error(
        `Quick Capture has reached its ${MAX_ITEMS.toLocaleString()} item limit. Export and delete captures before adding more.`
      );
    }

    const item = createCapture(
      {
        ...rawInput,
        tags: [
          ...draft.settings.defaultTags,
          ...normalizeTags(rawInput?.tags)
        ]
      },
      now
    );
    draft.items.unshift(item);

    if (contextFingerprint) {
      draft.recentContextEvents = appendContextReceipt(
        draft.recentContextEvents,
        {
          fingerprint: contextFingerprint,
          capturedAt: now,
          itemId: item.id
        }
      );
    }

    const archivedCount = applyAutoArchive(draft, now);
    assertMutationCanFit(draft, current);
    draft.pendingError = null;
    return { duplicate: false, item, archivedCount };
  });
}

export function updateStoredItem(itemId, changes, now = Date.now()) {
  return mutateState((draft, current) => {
    const index = draft.items.findIndex((item) => item.id === itemId);
    if (index === -1) {
      throw new Error("Capture not found.");
    }

    draft.items[index] = updateCapture(draft.items[index], changes, now);
    assertMutationCanFit(draft, current);
    draft.pendingError = null;
    return { item: draft.items[index] };
  });
}

export function bulkUpdateStoredItems(itemIds, action, now = Date.now()) {
  const ids = new Set(Array.isArray(itemIds) ? itemIds : []);
  const supportedActions = new Set(["archive", "unarchive", "pin", "unpin"]);
  if (!supportedActions.has(action)) {
    throw new Error("That bulk action is not supported.");
  }

  return mutateState((draft, current) => {
    let updatedCount = 0;
    for (const item of draft.items) {
      if (!ids.has(item.id)) {
        continue;
      }

      if (action === "archive") {
        item.archived = true;
      } else if (action === "unarchive") {
        item.archived = false;
      } else if (action === "pin") {
        item.pinned = true;
      } else {
        item.pinned = false;
      }
      item.updatedAt = now;
      updatedCount += 1;
    }
    assertMutationCanFit(draft, current);
    draft.pendingError = null;
    return { updatedCount };
  });
}

export function deleteStoredItems(itemIds) {
  const ids = new Set(Array.isArray(itemIds) ? itemIds : []);
  return mutateState((draft) => {
    const previousCount = draft.items.length;
    draft.items = draft.items.filter((item) => !ids.has(item.id));
    draft.pendingError = null;
    return { deletedCount: previousCount - draft.items.length };
  });
}

export function clearStoredItems(scope) {
  if (!["archive", "all"].includes(scope)) {
    throw new Error("Choose archive or all when clearing captures.");
  }

  return mutateState((draft) => {
    const previousCount = draft.items.length;
    draft.items =
      scope === "archive"
        ? draft.items.filter((item) => !item.archived)
        : [];
    draft.recentContextEvents = [];
    draft.pendingError = null;
    return { deletedCount: previousCount - draft.items.length };
  });
}

export function updateStoredSettings(changes, now = Date.now()) {
  return mutateState((draft, current) => {
    draft.settings = sanitizeSettings({ ...draft.settings, ...changes });
    const archivedCount = applyAutoArchive(draft, now);
    assertMutationCanFit(draft, current);
    draft.pendingError = null;
    return { settings: draft.settings, archivedCount };
  });
}

export function importStoredData(rawData, mode = "merge", now = Date.now()) {
  const imported = parseImportData(rawData, now);
  return mutateState((draft, current) => {
    const result = mergeImportedData(draft, imported, { mode });
    assertMutationCanFit(draft, current);
    draft.pendingError = null;
    return result;
  });
}

export function recordPendingError(error, source = "capture", now = Date.now()) {
  const message =
    error instanceof Error ? error.message : String(error || "Unknown error");
  return mutateState((draft) => {
    draft.pendingError = {
      message: message.slice(0, 500),
      source: String(source).slice(0, 80),
      createdAt: now
    };
    return { pendingError: draft.pendingError };
  });
}

export function clearPendingError() {
  return mutateState((draft) => {
    draft.pendingError = null;
    return { cleared: true };
  });
}

export function runRetention(now = Date.now()) {
  return mutateState((draft) => ({
    archivedCount: applyAutoArchive(draft, now)
  }));
}

export async function getStorageInfo(state = null) {
  requireStorage();
  const [bytesInUse, currentState] = await Promise.all([
    extensionApi.storage.local.getBytesInUse(null),
    state ? Promise.resolve(state) : loadState({ repair: false })
  ]);
  const health = getStorageHealth(bytesInUse, getQuotaBytes());
  return {
    ...health,
    estimatedStateBytes: estimateStateBytes(currentState),
    retention: getRetentionSummary(currentState)
  };
}

export async function sendBackgroundRequest(type, payload = {}) {
  if (!extensionApi?.runtime?.sendMessage) {
    throw new Error("Quick Capture background service is unavailable.");
  }

  const response = await extensionApi.runtime.sendMessage({
    type,
    ...payload
  });
  if (!response?.ok) {
    throw new Error(response?.error || "Quick Capture could not complete that action.");
  }
  return response.data;
}
