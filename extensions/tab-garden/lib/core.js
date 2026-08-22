export const STATE_KEY = "tabGardenState";
export const STATE_VERSION = 3;
export const MAX_SESSIONS = 100;
export const MAX_SNOOZES = 250;
export const MAX_TABS_PER_SESSION = 300;
export const MAX_TOTAL_SESSION_TABS = 5000;
export const MAX_HISTORY_ITEMS = 100;
export const MAX_NAME_LENGTH = 80;
export const MAX_TITLE_LENGTH = 240;
export const MAX_GROUP_LABEL_LENGTH = 80;
export const MAX_URL_LENGTH = 4096;
export const MAX_VALID_TIMESTAMP = 8_640_000_000_000_000;
export const MAX_STATE_BYTES = 8 * 1024 * 1024;
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

const RESTORABLE_PROTOCOLS = new Set(["http:", "https:", "file:"]);
const RESTORE_TARGETS = new Set(["current", "new"]);
const SESSION_SOURCES = new Set(["saved", "archive"]);
const SNOOZE_STATUSES = new Set([
  "scheduled",
  "restoring",
  "restored",
  "attention"
]);
const HISTORY_TYPES = new Set([
  "saved",
  "archived",
  "restored",
  "snoozed",
  "awakened",
  "grouped",
  "error"
]);

export const SNOOZE_PRESETS = Object.freeze([
  { id: "15-minutes", label: "15 minutes" },
  { id: "1-hour", label: "1 hour" },
  { id: "tomorrow", label: "Tomorrow morning" },
  { id: "next-week", label: "Next week" }
]);

function createId(prefix) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function cleanString(value, maximumLength) {
  return String(value ?? "").trim().slice(0, maximumLength);
}

export function isValidTimestamp(value) {
  return (
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_VALID_TIMESTAMP &&
    Number.isFinite(new Date(value).getTime())
  );
}

function cleanTimestamp(value, fallback = Date.now()) {
  return isValidTimestamp(value) ? value : fallback;
}

function cleanCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function getJsonByteSize(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function getStateByteSize(state) {
  return getJsonByteSize({ [STATE_KEY]: state });
}

export function getEffectiveTabUrl(tab) {
  if (typeof tab === "string") {
    return tab;
  }

  if (typeof tab?.pendingUrl === "string" && tab.pendingUrl.trim()) {
    return tab.pendingUrl;
  }

  return typeof tab?.url === "string" ? tab.url : "";
}

export function isRestorableUrl(rawUrl) {
  if (
    typeof rawUrl !== "string" ||
    !rawUrl.trim() ||
    rawUrl.length > MAX_URL_LENGTH
  ) {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    if (!RESTORABLE_PROTOCOLS.has(parsed.protocol)) {
      return false;
    }
    if (parsed.protocol === "file:") {
      return true;
    }
    return (
      Boolean(parsed.hostname) &&
      parsed.hostname.length <= 253 &&
      !parsed.hostname.includes("..")
    );
  } catch {
    return false;
  }
}

export function getUnsupportedUrlReason(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return "This tab does not expose a restorable address.";
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "This tab does not expose a valid address.";
  }

  if (parsed.protocol === "chrome:" || parsed.protocol === "edge:") {
    return "Browser settings and internal pages cannot be archived or snoozed.";
  }

  if (parsed.protocol === "chrome-extension:" || parsed.protocol === "moz-extension:") {
    return "Extension pages cannot be archived or snoozed.";
  }

  return "Only http, https, and local file tabs can be restored safely.";
}

export function normalizeDomain(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    throw new Error("A website address is required.");
  }

  const input = rawInput.trim();
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input
    : `https://${input}`;

  let parsed;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error("That does not look like a valid website.");
  }

  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error("Only http and https tabs have a website domain.");
  }

  const domain = parsed.hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");

  if (!domain || domain.length > 253 || domain.includes("..")) {
    throw new Error("That does not look like a valid website.");
  }

  return domain;
}

export function getDomainGroup(rawUrl) {
  if (!isRestorableUrl(rawUrl)) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "file:") {
      return { key: "local-files", label: "Local files" };
    }

    const domain = normalizeDomain(rawUrl);
    return { key: domain, label: domain };
  } catch {
    return null;
  }
}

export function normalizeComparableUrl(rawUrl) {
  if (!isRestorableUrl(rawUrl)) {
    return null;
  }

  const parsed = new URL(rawUrl);
  parsed.hostname = parsed.hostname.toLowerCase();
  return parsed.href;
}

export function countDuplicateTabs(tabs) {
  const seen = new Set();
  let duplicates = 0;

  for (const tab of Array.isArray(tabs) ? tabs : []) {
    const comparable = normalizeComparableUrl(getEffectiveTabUrl(tab));
    if (!comparable) {
      continue;
    }

    if (seen.has(comparable)) {
      duplicates += 1;
    } else {
      seen.add(comparable);
    }
  }

  return duplicates;
}

export function getDefaultSessionName(now = Date.now()) {
  const date = new Date(cleanTimestamp(now));
  const pad = (value) => String(value).padStart(2, "0");
  return `Garden ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function normalizeSessionName(value, fallback = "Untitled garden") {
  return cleanString(value, MAX_NAME_LENGTH) || fallback;
}

export function toStoredTab(tab, options = {}) {
  const effectiveUrl = getEffectiveTabUrl(tab);
  if (!isRestorableUrl(effectiveUrl)) {
    throw new Error(getUnsupportedUrlReason(effectiveUrl));
  }

  const now = cleanTimestamp(options.now);
  const groupLabel = cleanString(
    options.groupLabel ?? tab.groupLabel,
    MAX_GROUP_LABEL_LENGTH
  );

  return {
    id: cleanString(tab.savedId ?? tab.id, 120) || createId("tab"),
    title: cleanString(tab.title, MAX_TITLE_LENGTH) || "Untitled tab",
    url: new URL(effectiveUrl).href,
    pinned: Boolean(tab.pinned),
    groupLabel,
    savedAt: cleanTimestamp(tab.savedAt, now)
  };
}

function sanitizeTab(rawTab, index, now) {
  try {
    return toStoredTab(
      {
        ...rawTab,
        savedId:
          cleanString(rawTab?.id, 120) || `recovered-tab-${index}-${createId("item")}`
      },
      {
        groupLabel: rawTab?.groupLabel ?? rawTab?.group,
        now
      }
    );
  } catch {
    return null;
  }
}

export function createSession({
  name,
  tabs,
  source = "saved",
  now = Date.now()
}) {
  const createdAt = cleanTimestamp(now);
  const storedTabs = (Array.isArray(tabs) ? tabs : [])
    .slice(0, MAX_TABS_PER_SESSION)
    .map((tab, index) => sanitizeTab(tab, index, createdAt))
    .filter(Boolean);

  if (!storedTabs.length) {
    throw new Error("There are no restorable tabs to save.");
  }

  return {
    id: createId("session"),
    name: normalizeSessionName(name, getDefaultSessionName(createdAt)),
    source: SESSION_SOURCES.has(source) ? source : "saved",
    tabs: storedTabs,
    createdAt,
    updatedAt: createdAt
  };
}

function sanitizeSession(rawSession, index, now) {
  const rawTabs = rawSession?.tabs ?? rawSession?.items;
  const tabs = (Array.isArray(rawTabs) ? rawTabs : [])
    .slice(0, MAX_TABS_PER_SESSION)
    .map((tab, tabIndex) => sanitizeTab(tab, tabIndex, now))
    .filter(Boolean);

  if (!tabs.length) {
    return null;
  }

  const createdAt = cleanTimestamp(
    rawSession?.createdAt ?? rawSession?.archivedAt,
    now
  );

  return {
    id:
      cleanString(rawSession?.id, 120) ||
      `recovered-session-${index}-${createId("item")}`,
    name: normalizeSessionName(
      rawSession?.name ?? rawSession?.title,
      getDefaultSessionName(createdAt)
    ),
    source: SESSION_SOURCES.has(rawSession?.source)
      ? rawSession.source
      : rawSession?.archived
        ? "archive"
        : "saved",
    tabs,
    createdAt,
    updatedAt: cleanTimestamp(rawSession?.updatedAt, createdAt)
  };
}

export function createSnooze({ tab, dueAt, now = Date.now() }) {
  const snoozedAt = cleanTimestamp(now);
  if (!isValidTimestamp(dueAt) || dueAt <= snoozedAt) {
    throw new Error("Choose a snooze time in the future.");
  }

  return {
    id: createId("snooze"),
    tab: toStoredTab(tab, { now: snoozedAt }),
    snoozedAt,
    dueAt,
    status: "scheduled",
    restoreStartedAt: null,
    restoredAt: null,
    attempts: 0,
    lastAttemptAt: null,
    lastError: ""
  };
}

function sanitizeSnooze(rawSnooze, index, now) {
  const dueAt = rawSnooze?.dueAt ?? rawSnooze?.wakeAt;
  if (!isValidTimestamp(dueAt)) {
    return null;
  }

  const tab = sanitizeTab(rawSnooze?.tab ?? rawSnooze, index, now);
  if (!tab) {
    return null;
  }

  let status = SNOOZE_STATUSES.has(rawSnooze?.status)
    ? rawSnooze.status
    : "scheduled";
  const restoreStartedAt = isValidTimestamp(rawSnooze?.restoreStartedAt)
    ? rawSnooze.restoreStartedAt
    : null;
  const restoredAt = isValidTimestamp(rawSnooze?.restoredAt)
    ? rawSnooze.restoredAt
    : null;
  if (
    (status === "restoring" && !restoreStartedAt) ||
    (status === "restored" && !restoredAt)
  ) {
    status = "attention";
  }

  return {
    id:
      cleanString(rawSnooze?.id, 120) ||
      `recovered-snooze-${index}-${createId("item")}`,
    tab,
    snoozedAt: cleanTimestamp(rawSnooze?.snoozedAt, tab.savedAt),
    dueAt,
    status,
    restoreStartedAt,
    restoredAt,
    attempts: cleanCount(rawSnooze?.attempts),
    lastAttemptAt: isValidTimestamp(rawSnooze?.lastAttemptAt)
      ? rawSnooze.lastAttemptAt
      : null,
    lastError: cleanString(rawSnooze?.lastError, 180)
  };
}

export function calculateSnoozeTime(presetId, now = Date.now()) {
  if (presetId === "15-minutes") {
    return now + 15 * MINUTE_MS;
  }

  if (presetId === "1-hour") {
    return now + HOUR_MS;
  }

  const date = new Date(now);
  if (presetId === "tomorrow") {
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
    return date.getTime();
  }

  if (presetId === "next-week") {
    date.setDate(date.getDate() + 7);
    date.setHours(9, 0, 0, 0);
    return date.getTime();
  }

  throw new Error("Choose a valid snooze time.");
}

export function dedupeTabsForRestore(tabs, existingUrls = []) {
  const seen = new Set(
    (Array.isArray(existingUrls) ? existingUrls : [])
      .map(normalizeComparableUrl)
      .filter(Boolean)
  );
  const unique = [];

  for (const tab of Array.isArray(tabs) ? tabs : []) {
    const comparable = normalizeComparableUrl(tab?.url);
    if (!comparable || seen.has(comparable)) {
      continue;
    }

    seen.add(comparable);
    unique.push(tab);
  }

  return unique;
}

export function createDefaultStatistics() {
  return {
    sessionsSaved: 0,
    windowsArchived: 0,
    tabsArchived: 0,
    tabsRestored: 0,
    tabsSnoozed: 0,
    tabsAwakened: 0,
    domainsGrouped: 0,
    lastActivityAt: null
  };
}

export function createDefaultState() {
  return {
    version: STATE_VERSION,
    sessions: [],
    snoozes: [],
    settings: {
      includePinned: false,
      restoreTarget: "new"
    },
    statistics: createDefaultStatistics(),
    history: []
  };
}

function sanitizeStatistics(rawStatistics) {
  const statistics = createDefaultStatistics();
  for (const key of Object.keys(statistics)) {
    if (key === "lastActivityAt") {
      statistics[key] = isValidTimestamp(rawStatistics?.[key])
        ? rawStatistics[key]
        : null;
    } else {
      statistics[key] = cleanCount(rawStatistics?.[key]);
    }
  }
  return statistics;
}

function sanitizeHistory(rawHistory, now) {
  return (Array.isArray(rawHistory) ? rawHistory : [])
    .map((item, index) => ({
      id: cleanString(item?.id, 120) || `history-${index}-${createId("item")}`,
      type: HISTORY_TYPES.has(item?.type) ? item.type : "error",
      detail: cleanString(item?.detail, 160),
      count: cleanCount(item?.count),
      createdAt: cleanTimestamp(item?.createdAt, now)
    }))
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, MAX_HISTORY_ITEMS);
}

function trimStateToByteBudget(state) {
  const baseState = {
    ...state,
    sessions: [],
    history: []
  };
  let retainedBytes = getStateByteSize(baseState);
  const sessions = [];

  for (const session of state.sessions) {
    const itemBytes = getJsonByteSize(session) + (sessions.length ? 1 : 0);
    if (retainedBytes + itemBytes > MAX_STATE_BYTES) {
      break;
    }
    sessions.push(session);
    retainedBytes += itemBytes;
  }

  const history = [];
  for (const event of state.history) {
    const itemBytes = getJsonByteSize(event) + (history.length ? 1 : 0);
    if (retainedBytes + itemBytes > MAX_STATE_BYTES) {
      break;
    }
    history.push(event);
    retainedBytes += itemBytes;
  }

  state.sessions = sessions;
  state.history = history;
  return state;
}

export function sanitizeState(value) {
  const state = createDefaultState();
  const now = Date.now();
  const rawSessions = Array.isArray(value?.sessions)
    ? value.sessions
    : Array.isArray(value?.archives)
      ? value.archives
      : [];
  const sessionIds = new Set();

  state.sessions = capSessions(
    rawSessions
      .map((session, index) => sanitizeSession(session, index, now))
      .filter((session) => {
        if (!session || sessionIds.has(session.id)) {
          return false;
        }
        sessionIds.add(session.id);
        return true;
      })
      .sort((left, right) => right.createdAt - left.createdAt)
  );

  const rawSnoozes = Array.isArray(value?.snoozes)
    ? value.snoozes
    : Array.isArray(value?.snoozedTabs)
      ? value.snoozedTabs
      : [];
  const snoozeIds = new Set();

  state.snoozes = rawSnoozes
    .map((snooze, index) => sanitizeSnooze(snooze, index, now))
    .filter((snooze) => {
      if (!snooze || snoozeIds.has(snooze.id)) {
        return false;
      }
      snoozeIds.add(snooze.id);
      return true;
    })
    .sort((left, right) => left.dueAt - right.dueAt)
    .slice(0, MAX_SNOOZES);

  const rawSettings = value?.settings ?? value ?? {};
  state.settings.includePinned = rawSettings.includePinned === true;
  state.settings.restoreTarget = RESTORE_TARGETS.has(rawSettings.restoreTarget)
    ? rawSettings.restoreTarget
    : "new";
  state.statistics = sanitizeStatistics(value?.statistics ?? value?.stats);
  state.history = sanitizeHistory(value?.history, now);

  return trimStateToByteBudget(state);
}

export function addSession(state, session) {
  state.sessions = capSessions([
    session,
    ...state.sessions.filter((item) => item.id !== session.id)
  ]);
  return state;
}

function capSessions(sessions) {
  const retained = [];
  let retainedTabs = 0;

  for (const session of [...sessions]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, MAX_SESSIONS)) {
    if (retainedTabs + session.tabs.length > MAX_TOTAL_SESSION_TABS) {
      break;
    }
    retained.push(session);
    retainedTabs += session.tabs.length;
  }

  return retained;
}

export function addSnooze(state, snooze) {
  if (state.snoozes.length >= MAX_SNOOZES) {
    throw new Error(
      `Tab Garden can keep up to ${MAX_SNOOZES} snoozed tabs. Restore or cancel one first.`
    );
  }

  state.snoozes = [...state.snoozes, snooze].sort(
    (left, right) => left.dueAt - right.dueAt
  );
  return state;
}

export function getNextSnoozeDueAt(state) {
  return state?.snoozes?.reduce(
    (earliest, snooze) =>
      snooze.status === "scheduled"
        ? Math.min(earliest, snooze.dueAt)
        : earliest,
    Number.POSITIVE_INFINITY
  );
}

export function bumpStatistics(state, changes, now = Date.now()) {
  for (const [key, amount] of Object.entries(changes)) {
    if (
      key !== "lastActivityAt" &&
      Object.hasOwn(state.statistics, key) &&
      Number.isFinite(amount)
    ) {
      state.statistics[key] = Math.max(
        0,
        cleanCount(state.statistics[key]) + Math.trunc(amount)
      );
    }
  }

  state.statistics.lastActivityAt = now;
  return state;
}

export function addHistory(state, { type, detail = "", count = 0, now = Date.now() }) {
  state.history = [
    {
      id: createId("history"),
      type: HISTORY_TYPES.has(type) ? type : "error",
      detail: cleanString(detail, 160),
      count: cleanCount(count),
      createdAt: now
    },
    ...state.history
  ].slice(0, MAX_HISTORY_ITEMS);
  return state;
}
