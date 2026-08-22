export const STATE_KEY = "quickCaptureState";
export const STATE_VERSION = 1;
export const EXPORT_FORMAT = "quick-capture";
export const EXPORT_VERSION = 1;

export const ITEM_TYPES = Object.freeze(["note", "selection", "link", "page"]);
export const POST_CAPTURE_BEHAVIORS = Object.freeze([
  "stay",
  "close",
  "open-inbox"
]);
export const BADGE_MODES = Object.freeze(["inbox", "unarchived", "none"]);
export const THEMES = Object.freeze(["system", "dark", "light"]);
export const SORT_MODES = Object.freeze([
  "newest",
  "oldest",
  "updated",
  "title"
]);
export const STATUS_FILTERS = Object.freeze([
  "inbox",
  "archived",
  "pinned",
  "all"
]);

export const MAX_ITEMS = 20_000;
export const MAX_TEXT_LENGTH = 100_000;
export const MAX_TITLE_LENGTH = 500;
export const MAX_URL_LENGTH = 4_096;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 32;
export const MAX_CONTEXT_LENGTH = 240;
export const MAX_CONTEXT_RECEIPTS = 50;
export const CONTEXT_DEDUPE_WINDOW_MS = 1_500;
export const DAY_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;
export const STORAGE_WARNING_RATIO = 0.75;
export const STORAGE_CRITICAL_RATIO = 0.85;
export const STORAGE_BLOCK_RATIO = 0.92;

const ITEM_TYPE_SET = new Set(ITEM_TYPES);
const POST_CAPTURE_SET = new Set(POST_CAPTURE_BEHAVIORS);
const BADGE_MODE_SET = new Set(BADGE_MODES);
const THEME_SET = new Set(THEMES);
const SORT_MODE_SET = new Set(SORT_MODES);
const STATUS_FILTER_SET = new Set(STATUS_FILTERS);

function cleanString(value, maximum, { trim = true } = {}) {
  const cleaned = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const normalized = trim ? cleaned.trim() : cleaned;
  return normalized.slice(0, maximum);
}

function normalizeTimestamp(value, fallback) {
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }

  const timestamp = Math.floor(value);
  return Number.isFinite(new Date(timestamp).getTime()) ? timestamp : fallback;
}

export function createCaptureId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `capture-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function normalizeTags(input) {
  const values = Array.isArray(input) ? input : String(input ?? "").split(",");
  const seen = new Set();
  const tags = [];

  for (const value of values) {
    const tag = String(value ?? "")
      .normalize("NFKC")
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, " ")
      .toLocaleLowerCase()
      .slice(0, MAX_TAG_LENGTH);

    if (!tag || seen.has(tag)) {
      continue;
    }

    seen.add(tag);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) {
      break;
    }
  }

  return tags;
}

export function canonicalizeUrl(rawUrl) {
  const input = String(rawUrl ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (!input) {
    throw new Error("A source URL is required.");
  }
  if (input.length > MAX_URL_LENGTH) {
    throw new Error(`Source URLs must be ${MAX_URL_LENGTH} characters or fewer.`);
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("That source URL is not valid.");
  }

  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Only http and https source URLs can be saved.");
  }

  if (url.username || url.password) {
    throw new Error("Source URLs containing credentials cannot be saved.");
  }

  url.hostname = url.hostname.toLowerCase();
  return url.toString();
}

export function getSafeUrl(rawUrl) {
  try {
    return canonicalizeUrl(rawUrl);
  } catch {
    return "";
  }
}

export function isSafeUrl(rawUrl) {
  return Boolean(getSafeUrl(rawUrl));
}

export function sanitizeSelectionContext(rawContext) {
  if (!rawContext || typeof rawContext !== "object") {
    return null;
  }

  const pageUrl = getSafeUrl(rawContext.pageUrl);
  const context = {
    pageTitle: cleanString(rawContext.pageTitle, MAX_TITLE_LENGTH),
    pageUrl,
    before: cleanString(rawContext.before, MAX_CONTEXT_LENGTH),
    after: cleanString(rawContext.after, MAX_CONTEXT_LENGTH)
  };

  return Object.values(context).some(Boolean) ? context : null;
}

function normalizeCaptureInput(rawInput, now, id) {
  const type = ITEM_TYPE_SET.has(rawInput?.type) ? rawInput.type : "note";
  let text = cleanString(rawInput?.text, MAX_TEXT_LENGTH);
  const title = cleanString(rawInput?.title, MAX_TITLE_LENGTH);
  const suppliedUrl = cleanString(rawInput?.url, MAX_URL_LENGTH);
  const url = suppliedUrl ? canonicalizeUrl(suppliedUrl) : "";

  if (["link", "page"].includes(type) && !url) {
    throw new Error(`${type === "link" ? "Link" : "Page"} captures need a safe source URL.`);
  }

  if (!text && ["link", "page"].includes(type)) {
    text = title || url;
  }

  if (!text) {
    throw new Error(
      type === "selection"
        ? "Select some text before capturing it."
        : "Write something before saving."
    );
  }

  return {
    id,
    type,
    text,
    title,
    url,
    tags: normalizeTags(rawInput?.tags),
    createdAt: now,
    updatedAt: now,
    pinned: Boolean(rawInput?.pinned),
    archived: Boolean(rawInput?.archived),
    selectionContext:
      ["selection", "link"].includes(type)
        ? sanitizeSelectionContext(rawInput?.selectionContext)
        : null
  };
}

export function createCapture(rawInput, now = Date.now(), id = createCaptureId()) {
  return normalizeCaptureInput(rawInput, now, id);
}

export function sanitizeStoredItem(rawItem, fallbackId, now = Date.now()) {
  if (!rawItem || typeof rawItem !== "object" || !ITEM_TYPE_SET.has(rawItem.type)) {
    throw new Error("Invalid capture item.");
  }

  const id =
    typeof rawItem.id === "string" && rawItem.id.trim()
      ? cleanString(rawItem.id, 128)
      : fallbackId;
  const createdAt = normalizeTimestamp(rawItem.createdAt, now);
  const updatedAt = Math.max(
    createdAt,
    normalizeTimestamp(rawItem.updatedAt, createdAt)
  );

  const suppliedUrl = cleanString(rawItem.url, MAX_URL_LENGTH);
  const url = suppliedUrl ? getSafeUrl(suppliedUrl) : "";
  if (["link", "page"].includes(rawItem.type) && !url) {
    throw new Error("Stored link and page captures need a safe URL.");
  }

  let text = cleanString(rawItem.text, MAX_TEXT_LENGTH);
  const title = cleanString(rawItem.title, MAX_TITLE_LENGTH);
  if (!text && ["link", "page"].includes(rawItem.type)) {
    text = title || url;
  }
  if (!text) {
    throw new Error("Stored captures need text.");
  }

  return {
    id,
    type: rawItem.type,
    text,
    title,
    url,
    tags: normalizeTags(rawItem.tags),
    createdAt,
    updatedAt,
    pinned: Boolean(rawItem.pinned),
    archived: Boolean(rawItem.archived),
    selectionContext:
      ["selection", "link"].includes(rawItem.type)
        ? sanitizeSelectionContext(rawItem.selectionContext)
        : null
  };
}

export function updateCapture(item, changes, now = Date.now()) {
  if (!item?.id) {
    throw new Error("Capture not found.");
  }

  const next = normalizeCaptureInput(
    {
      ...item,
      text: changes.text ?? item.text,
      title: changes.title ?? item.title,
      url: changes.url ?? item.url,
      tags: changes.tags ?? item.tags,
      pinned: changes.pinned ?? item.pinned,
      archived: changes.archived ?? item.archived,
      selectionContext: changes.selectionContext ?? item.selectionContext
    },
    now,
    item.id
  );

  next.createdAt = item.createdAt;
  next.updatedAt = now;
  return next;
}

export function createDefaultSettings() {
  return {
    postCapture: "stay",
    badgeMode: "unarchived",
    defaultTags: [],
    autoArchiveDays: 0,
    theme: "system"
  };
}

export function sanitizeSettings(rawSettings) {
  const defaults = createDefaultSettings();
  const autoArchiveDays = Number(rawSettings?.autoArchiveDays);

  return {
    postCapture: POST_CAPTURE_SET.has(rawSettings?.postCapture)
      ? rawSettings.postCapture
      : defaults.postCapture,
    badgeMode: BADGE_MODE_SET.has(rawSettings?.badgeMode)
      ? rawSettings.badgeMode
      : defaults.badgeMode,
    defaultTags: normalizeTags(rawSettings?.defaultTags),
    autoArchiveDays:
      Number.isInteger(autoArchiveDays) &&
      autoArchiveDays >= 1 &&
      autoArchiveDays <= 3_650
        ? autoArchiveDays
        : 0,
    theme: THEME_SET.has(rawSettings?.theme)
      ? rawSettings.theme
      : defaults.theme
  };
}

export function createDefaultState() {
  return {
    version: STATE_VERSION,
    items: [],
    settings: createDefaultSettings(),
    recentContextEvents: [],
    pendingError: null
  };
}

function sanitizePendingError(rawError, now) {
  if (!rawError || typeof rawError !== "object") {
    return null;
  }

  const message = cleanString(rawError.message, 500);
  if (!message) {
    return null;
  }

  return {
    message,
    source: cleanString(rawError.source, 80) || "capture",
    createdAt: normalizeTimestamp(rawError.createdAt, now)
  };
}

function sanitizeContextReceipts(rawReceipts, now) {
  if (!Array.isArray(rawReceipts)) {
    return [];
  }

  const minimumTime = now - Math.max(CONTEXT_DEDUPE_WINDOW_MS * 4, 10_000);
  return rawReceipts
    .filter(
      (receipt) =>
        receipt &&
        typeof receipt.fingerprint === "string" &&
        receipt.fingerprint &&
        Number.isFinite(receipt.capturedAt) &&
        receipt.capturedAt >= minimumTime
    )
    .slice(-MAX_CONTEXT_RECEIPTS)
    .map((receipt) => ({
      fingerprint: cleanString(receipt.fingerprint, 128),
      capturedAt: Math.floor(receipt.capturedAt),
      itemId: cleanString(receipt.itemId, 128)
    }));
}

export function sanitizeState(rawState, now = Date.now()) {
  const state = createDefaultState();
  const rawItems = Array.isArray(rawState?.items) ? rawState.items : [];
  const seenIds = new Set();

  for (const [index, rawItem] of rawItems.entries()) {
    try {
      const item = sanitizeStoredItem(
        rawItem,
        `recovered-${index}-${now}`,
        now
      );
      if (seenIds.has(item.id)) {
        continue;
      }
      seenIds.add(item.id);
      state.items.push(item);
      if (state.items.length >= MAX_ITEMS) {
        break;
      }
    } catch {
      // Malformed records are discarded while all valid local captures survive.
    }
  }

  state.settings = sanitizeSettings(rawState?.settings);
  state.recentContextEvents = sanitizeContextReceipts(
    rawState?.recentContextEvents,
    now
  );
  state.pendingError = sanitizePendingError(rawState?.pendingError, now);
  return state;
}

export function matchesSearch(item, rawQuery) {
  const query = cleanString(rawQuery, 500).toLocaleLowerCase();
  if (!query) {
    return true;
  }

  const terms = query.split(/\s+/).filter(Boolean);
  const haystack = [
    item?.text,
    item?.title,
    item?.url,
    ...(Array.isArray(item?.tags) ? item.tags : [])
  ]
    .join("\n")
    .toLocaleLowerCase();

  return terms.every((term) => haystack.includes(term));
}

export function filterItems(
  items,
  { query = "", type = "all", status = "inbox" } = {}
) {
  const normalizedStatus = STATUS_FILTER_SET.has(status) ? status : "inbox";
  const normalizedType = ITEM_TYPE_SET.has(type) ? type : "all";

  return items.filter((item) => {
    if (normalizedType !== "all" && item.type !== normalizedType) {
      return false;
    }

    if (normalizedStatus === "inbox" && item.archived) {
      return false;
    }
    if (normalizedStatus === "archived" && !item.archived) {
      return false;
    }
    if (normalizedStatus === "pinned" && !item.pinned) {
      return false;
    }

    return matchesSearch(item, query);
  });
}

export function sortItems(items, rawSort = "newest") {
  const sort = SORT_MODE_SET.has(rawSort) ? rawSort : "newest";
  return [...items].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }

    if (sort === "oldest") {
      return left.createdAt - right.createdAt || left.id.localeCompare(right.id);
    }
    if (sort === "updated") {
      return right.updatedAt - left.updatedAt || right.createdAt - left.createdAt;
    }
    if (sort === "title") {
      const leftTitle = (left.title || left.text).toLocaleLowerCase();
      const rightTitle = (right.title || right.text).toLocaleLowerCase();
      return leftTitle.localeCompare(rightTitle) || right.createdAt - left.createdAt;
    }

    return right.createdAt - left.createdAt || left.id.localeCompare(right.id);
  });
}

export function queryItems(items, options = {}) {
  return sortItems(filterItems(items, options), options.sort);
}

function stableContextPayload(rawInput) {
  const selectionContext = sanitizeSelectionContext(rawInput?.selectionContext);
  return {
    type: ITEM_TYPE_SET.has(rawInput?.type) ? rawInput.type : "note",
    text: cleanString(rawInput?.text, MAX_TEXT_LENGTH),
    title: cleanString(rawInput?.title, MAX_TITLE_LENGTH),
    url: getSafeUrl(rawInput?.url),
    pageTitle: selectionContext?.pageTitle ?? "",
    pageUrl: selectionContext?.pageUrl ?? "",
    before: selectionContext?.before ?? "",
    after: selectionContext?.after ?? ""
  };
}

function fallbackHash(value) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first ^= code;
    first = Math.imul(first, 0x01000193);
    second ^= code + ((second << 6) >>> 0) + (second >>> 2);
  }
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(
    second >>> 0
  )
    .toString(16)
    .padStart(8, "0")}-${value.length}`;
}

export async function buildContextFingerprint(rawInput) {
  const serialized = JSON.stringify(stableContextPayload(rawInput));
  if (globalThis.crypto?.subtle && typeof TextEncoder === "function") {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(serialized)
    );
    const hash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return `v2-${hash}`;
  }
  return `v2-${fallbackHash(serialized)}`;
}

export function isDuplicateContextEvent(
  receipts,
  fingerprint,
  now = Date.now(),
  windowMs = CONTEXT_DEDUPE_WINDOW_MS
) {
  return receipts.some(
    (receipt) =>
      receipt.fingerprint === fingerprint &&
      now >= receipt.capturedAt &&
      now - receipt.capturedAt <= windowMs
  );
}

export function appendContextReceipt(
  receipts,
  { fingerprint, capturedAt, itemId }
) {
  return [
    ...receipts.filter(
      (receipt) =>
        capturedAt - receipt.capturedAt <= CONTEXT_DEDUPE_WINDOW_MS * 4
    ),
    { fingerprint, capturedAt, itemId }
  ].slice(-MAX_CONTEXT_RECEIPTS);
}

export function applyAutoArchive(state, now = Date.now()) {
  const days = sanitizeSettings(state?.settings).autoArchiveDays;
  if (!days) {
    return 0;
  }

  const cutoff = now - days * DAY_MS;
  let archivedCount = 0;
  for (const item of state.items) {
    if (!item.archived && !item.pinned && item.createdAt <= cutoff) {
      item.archived = true;
      item.updatedAt = now;
      archivedCount += 1;
    }
  }
  return archivedCount;
}

export function getRetentionSummary(state, now = Date.now()) {
  const items = Array.isArray(state?.items) ? state.items : [];
  const activeItems = items.filter((item) => !item.archived);
  const archivedItems = items.filter((item) => item.archived);
  const pinnedItems = items.filter((item) => item.pinned);
  const autoArchiveCandidates = activeItems.filter((item) => !item.pinned);
  const oldestCreatedAt = items.reduce(
    (oldest, item) => Math.min(oldest, item.createdAt),
    Number.POSITIVE_INFINITY
  );

  return {
    total: items.length,
    active: activeItems.length,
    archived: archivedItems.length,
    pinned: pinnedItems.length,
    oldestCreatedAt: Number.isFinite(oldestCreatedAt) ? oldestCreatedAt : null,
    nextAutoArchiveAt:
      state?.settings?.autoArchiveDays && autoArchiveCandidates.length
        ? autoArchiveCandidates
            .reduce(
              (next, item) =>
                Math.min(
                  next,
                  item.createdAt + state.settings.autoArchiveDays * DAY_MS
                ),
              Number.POSITIVE_INFINITY
            )
        : null,
    calculatedAt: now
  };
}

export function getBadgeCount(state, mode = state?.settings?.badgeMode) {
  if (mode === "none") {
    return null;
  }
  if (mode === "inbox") {
    return state?.items?.length ?? 0;
  }
  return state?.items?.filter((item) => !item.archived).length ?? 0;
}

export function formatBadgeText(count) {
  if (!Number.isFinite(count) || count <= 0) {
    return "";
  }
  return count > 999 ? "999+" : String(Math.floor(count));
}

export function estimateStateBytes(state) {
  const serialized = JSON.stringify(state);
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(serialized).byteLength;
  }
  return serialized.length * 2;
}

export function getStorageHealth(
  bytesInUse,
  quotaBytes = DEFAULT_STORAGE_QUOTA_BYTES
) {
  const safeQuota =
    Number.isFinite(quotaBytes) && quotaBytes > 0
      ? quotaBytes
      : DEFAULT_STORAGE_QUOTA_BYTES;
  const safeBytes = Number.isFinite(bytesInUse) ? Math.max(0, bytesInUse) : 0;
  const ratio = safeBytes / safeQuota;
  let level = "healthy";

  if (ratio >= STORAGE_BLOCK_RATIO) {
    level = "blocked";
  } else if (ratio >= STORAGE_CRITICAL_RATIO) {
    level = "critical";
  } else if (ratio >= STORAGE_WARNING_RATIO) {
    level = "warning";
  }

  return {
    bytesInUse: safeBytes,
    quotaBytes: safeQuota,
    remainingBytes: Math.max(0, safeQuota - safeBytes),
    ratio,
    percentage: Math.min(100, Math.round(ratio * 1000) / 10),
    level,
    canAdd: ratio < STORAGE_BLOCK_RATIO
  };
}

export class StorageBudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = "StorageBudgetError";
  }
}

export function assertStateCanGrow(
  nextState,
  previousBytes = 0,
  quotaBytes = DEFAULT_STORAGE_QUOTA_BYTES
) {
  const nextBytes = estimateStateBytes(nextState);
  const health = getStorageHealth(nextBytes, quotaBytes);
  if (!health.canAdd && nextBytes > previousBytes) {
    throw new StorageBudgetError(
      "Quick Capture storage is almost full. Export or delete captures before adding more."
    );
  }
  return health;
}

export function formatBytes(bytes) {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1_024) {
    return `${value} B`;
  }
  if (value < 1_024 ** 2) {
    return `${(value / 1_024).toFixed(1)} KB`;
  }
  return `${(value / 1_024 ** 2).toFixed(2)} MB`;
}

export function createExportData(state, now = Date.now()) {
  const sanitized = sanitizeState(state, now);
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date(now).toISOString(),
    data: {
      items: sanitized.items,
      settings: sanitized.settings
    }
  };
}

export function parseImportData(rawData, now = Date.now()) {
  let payload = rawData;
  if (typeof rawData === "string") {
    try {
      payload = JSON.parse(rawData);
    } catch {
      throw new Error("The selected file is not valid JSON.");
    }
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    payload.format !== EXPORT_FORMAT ||
    payload.version !== EXPORT_VERSION ||
    !payload.data ||
    !Array.isArray(payload.data.items)
  ) {
    throw new Error("This is not a supported Quick Capture export.");
  }

  const sanitized = sanitizeState(
    {
      version: STATE_VERSION,
      items: payload.data.items,
      settings: payload.data.settings
    },
    now
  );

  return {
    items: sanitized.items,
    settings: sanitized.settings,
    sourceCount: payload.data.items.length,
    rejectedCount: payload.data.items.length - sanitized.items.length
  };
}

export function mergeImportedData(
  currentState,
  imported,
  { mode = "merge", idFactory = createCaptureId } = {}
) {
  if (!["merge", "replace"].includes(mode)) {
    throw new Error("Choose merge or replace for the import.");
  }

  if (mode === "replace") {
    currentState.items = imported.items.map((item) => ({ ...item }));
    currentState.settings = sanitizeSettings(imported.settings);
    currentState.recentContextEvents = [];
    currentState.pendingError = null;
    return {
      addedCount: currentState.items.length,
      replaced: true,
      rejectedCount: imported.rejectedCount
    };
  }

  const existingIds = new Set(currentState.items.map((item) => item.id));
  if (currentState.items.length + imported.items.length > MAX_ITEMS) {
    throw new Error(
      `This import would exceed the ${MAX_ITEMS.toLocaleString()} capture limit. Delete captures or use replace instead.`
    );
  }
  const importedItems = imported.items.map((item) => {
    const next = { ...item, tags: [...item.tags] };
    let attempts = 0;
    while (existingIds.has(next.id)) {
      next.id = idFactory();
      attempts += 1;
      if (attempts > 20) {
        next.id = `${createCaptureId()}-${attempts}`;
      }
    }
    existingIds.add(next.id);
    return next;
  });
  currentState.items = [...importedItems, ...currentState.items];

  return {
    addedCount: importedItems.length,
    replaced: false,
    rejectedCount: imported.rejectedCount
  };
}
