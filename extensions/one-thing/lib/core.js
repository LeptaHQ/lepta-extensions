export const STATE_KEY = "oneThingState";
export const STATE_VERSION = 4;
export const MAX_TITLE_LENGTH = 160;
export const MAX_WHY_LENGTH = 280;
export const MAX_LINKS = 8;
export const MAX_LINK_LABEL_LENGTH = 32;
export const MAX_URL_LENGTH = 2048;
export const MAX_HISTORY = 250;
export const MIN_TIMER_MINUTES = 1;
export const MAX_TIMER_MINUTES = 180;
export const UNDO_WINDOW_MS = 10_000;
const MAX_DATE_TIMESTAMP = 8.64e15;

const THEMES = new Set(["system", "dark", "light"]);
const ACCENTS = new Set(["orange", "cobalt", "lime", "violet"]);
const MOTION_PREFERENCES = new Set(["system", "reduce", "full"]);
const ROLLOVER_POLICIES = new Set(["ask", "carry", "archive"]);
const DEADLINES = new Set(["today", "none"]);
const HISTORY_OUTCOMES = new Set(["completed", "replaced", "expired"]);
const TIMER_MODES = new Set(["focus", "break"]);
const TIMER_STATUSES = new Set(["idle", "running", "paused", "finished"]);
const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function finiteTimestamp(value, fallback = null) {
  return Number.isFinite(value) && value >= 0 && value <= MAX_DATE_TIMESTAMP
    ? value
    : fallback;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

function cleanText(value, maximum) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maximum);
}

function stableStoredId(value, fallback) {
  const id = cleanText(value, 96);
  return id || fallback;
}

export function createId(prefix = "item") {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export function localDayKey(timestamp = Date.now(), timeZone) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error("A valid time is required to determine the local day.");
  }

  if (timeZone) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function nextLocalMidnight(timestamp = Date.now()) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error("A valid time is required to schedule the next local day.");
  }
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

export function normalizeQuickLinkUrl(rawValue) {
  const value = cleanText(rawValue, MAX_URL_LENGTH);
  if (!value) {
    throw new Error("Enter a link URL.");
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a complete URL, including http:// or https://.");
  }

  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Quick links must use http:// or https://.");
  }
  if (url.username || url.password) {
    throw new Error("Quick links cannot contain a username or password.");
  }

  return url.toString();
}

function sanitizeQuickLinks(value) {
  const links = [];
  const seenIds = new Set();
  const seenUrls = new Set();

  for (const [index, candidate] of (Array.isArray(value) ? value : []).entries()) {
    if (links.length >= MAX_LINKS) {
      break;
    }

    try {
      const url = normalizeQuickLinkUrl(candidate?.url);
      if (seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);
      const hostname = new URL(url).hostname.replace(/^www\./, "");
      const storedId = stableStoredId(candidate?.id, `link-recovered-${index}`);
      const id = seenIds.has(storedId) ? `link-recovered-${index}` : storedId;
      seenIds.add(id);
      links.push({
        id,
        label: cleanText(candidate?.label, MAX_LINK_LABEL_LENGTH) || hostname,
        url
      });
    } catch {
      // Invalid persisted links are excluded rather than exposed on the new tab.
    }
  }

  return links;
}

export function createDefaultSettings() {
  return {
    theme: "system",
    accent: "orange",
    showClock: true,
    showDate: true,
    showTimer: true,
    timer: {
      focusMinutes: 25,
      breakMinutes: 5,
      sound: true
    },
    rolloverPolicy: "ask",
    motion: "system",
    quickLinks: []
  };
}

function sanitizeSettings(value) {
  const defaults = createDefaultSettings();
  const timer = value?.timer ?? {};
  return {
    theme: THEMES.has(value?.theme) ? value.theme : defaults.theme,
    accent: ACCENTS.has(value?.accent) ? value.accent : defaults.accent,
    showClock:
      typeof value?.showClock === "boolean" ? value.showClock : defaults.showClock,
    showDate:
      typeof value?.showDate === "boolean" ? value.showDate : defaults.showDate,
    showTimer:
      typeof value?.showTimer === "boolean" ? value.showTimer : defaults.showTimer,
    timer: {
      focusMinutes: boundedInteger(
        timer.focusMinutes,
        defaults.timer.focusMinutes,
        MIN_TIMER_MINUTES,
        MAX_TIMER_MINUTES
      ),
      breakMinutes: boundedInteger(
        timer.breakMinutes,
        defaults.timer.breakMinutes,
        MIN_TIMER_MINUTES,
        MAX_TIMER_MINUTES
      ),
      sound: typeof timer.sound === "boolean" ? timer.sound : defaults.timer.sound
    },
    rolloverPolicy: ROLLOVER_POLICIES.has(value?.rolloverPolicy)
      ? value.rolloverPolicy
      : defaults.rolloverPolicy,
    motion: MOTION_PREFERENCES.has(value?.motion)
      ? value.motion
      : defaults.motion,
    quickLinks: sanitizeQuickLinks(value?.quickLinks)
  };
}

export function createIdleTimer() {
  return {
    mode: "focus",
    status: "idle",
    priorityId: null,
    durationMs: 0,
    remainingMs: 0,
    startedAt: null,
    endsAt: null,
    finishedAt: null
  };
}

function sanitizeTimer(value, now) {
  const idle = createIdleTimer();
  if (!value || !TIMER_STATUSES.has(value.status)) {
    return idle;
  }

  const mode = TIMER_MODES.has(value.mode) ? value.mode : "focus";
  const durationMs = boundedInteger(
    value.durationMs,
    0,
    MIN_TIMER_MINUTES * 60_000,
    MAX_TIMER_MINUTES * 60_000
  );
  if (!durationMs) {
    return idle;
  }

  const priorityId = cleanText(value.priorityId, 96) || null;
  const startedAt = finiteTimestamp(value.startedAt);
  const endsAt = finiteTimestamp(value.endsAt);
  const finishedAt = finiteTimestamp(value.finishedAt);
  const remainingMs = boundedInteger(value.remainingMs, durationMs, 0, durationMs);

  if (value.status === "running" && endsAt !== null) {
    if (endsAt <= now) {
      return {
        mode,
        status: "finished",
        priorityId,
        durationMs,
        remainingMs: 0,
        startedAt,
        endsAt: null,
        finishedAt: endsAt
      };
    }
    if (endsAt - now > durationMs) {
      return idle;
    }
    return {
      mode,
      status: "running",
      priorityId,
      durationMs,
      remainingMs,
      startedAt,
      endsAt,
      finishedAt: null
    };
  }

  if (value.status === "paused") {
    return {
      mode,
      status: "paused",
      priorityId,
      durationMs,
      remainingMs,
      startedAt,
      endsAt: null,
      finishedAt: null
    };
  }

  if (value.status === "finished") {
    return {
      mode,
      status: "finished",
      priorityId,
      durationMs,
      remainingMs: 0,
      startedAt,
      endsAt: null,
      finishedAt: finishedAt ?? now
    };
  }

  return idle;
}

function sanitizePriority(value, now) {
  const title = cleanText(value?.title, MAX_TITLE_LENGTH);
  if (!title) {
    return null;
  }

  const deadline = DEADLINES.has(value?.deadline) ? value.deadline : "today";
  const createdAt = finiteTimestamp(value?.createdAt, now);
  const completedAt = finiteTimestamp(value?.completedAt);
  const dayKey =
    deadline === "today" && DAY_KEY_PATTERN.test(value?.dayKey ?? "")
      ? value.dayKey
      : deadline === "today"
        ? localDayKey(createdAt)
        : null;

  return {
    id: stableStoredId(value?.id, `priority-recovered-${createdAt}`),
    title,
    why: cleanText(value?.why, MAX_WHY_LENGTH),
    deadline,
    dayKey,
    createdAt,
    updatedAt: finiteTimestamp(value?.updatedAt, createdAt),
    completedAt,
    undoUntil:
      completedAt === null ? null : finiteTimestamp(value?.undoUntil, completedAt),
    historyId:
      completedAt === null ? null : cleanText(value?.historyId, 96) || null,
    undoEvictedHistory:
      completedAt === null
        ? null
        : sanitizeHistoryEntry(value?.undoEvictedHistory, "undo", now)
  };
}

function sanitizeHistoryEntry(candidate, index, now) {
  const title = cleanText(candidate?.title, MAX_TITLE_LENGTH);
  const outcome = HISTORY_OUTCOMES.has(candidate?.outcome)
    ? candidate.outcome
    : null;
  if (!title || !outcome) {
    return null;
  }

  const endedAt = finiteTimestamp(candidate?.endedAt, now);
  return {
    id: stableStoredId(candidate?.id, `history-recovered-${index}-${endedAt}`),
    priorityId: stableStoredId(
      candidate?.priorityId,
      `priority-recovered-${index}`
    ),
    title,
    why: cleanText(candidate?.why, MAX_WHY_LENGTH),
    deadline: DEADLINES.has(candidate?.deadline) ? candidate.deadline : "none",
    startedAt: finiteTimestamp(candidate?.startedAt, endedAt),
    endedAt,
    outcome
  };
}

function sanitizeHistory(value, now) {
  const seenIds = new Set();
  const history = (Array.isArray(value) ? value : [])
    .slice(0, MAX_HISTORY * 4)
    .map((candidate, index) => sanitizeHistoryEntry(candidate, index, now))
    .filter((entry) => {
      if (!entry || seenIds.has(entry.id)) {
        return false;
      }
      seenIds.add(entry.id);
      return true;
    });

  return history
    .sort((left, right) => right.endedAt - left.endedAt)
    .slice(0, MAX_HISTORY);
}

export function createDefaultState() {
  return {
    version: STATE_VERSION,
    current: null,
    history: [],
    settings: createDefaultSettings(),
    timer: createIdleTimer(),
    rollover: {
      pending: null
    }
  };
}

export function sanitizeState(value, now = Date.now()) {
  const state = createDefaultState();
  const legacySettings = value?.preferences ?? {};
  const rawSettings = {
    ...legacySettings,
    ...(value?.settings ?? {})
  };
  if (!rawSettings.quickLinks && Array.isArray(value?.quickLinks)) {
    rawSettings.quickLinks = value.quickLinks;
  }

  state.current = sanitizePriority(value?.current ?? value?.priority, now);
  state.history = sanitizeHistory(value?.history, now);
  state.settings = sanitizeSettings(rawSettings);
  state.timer = sanitizeTimer(value?.timer, now);

  const pending = value?.rollover?.pending;
  if (
    state.current &&
    !state.current.completedAt &&
    pending &&
    pending.priorityId === state.current.id &&
    DAY_KEY_PATTERN.test(pending.fromDay ?? "")
  ) {
    state.rollover.pending = {
      priorityId: state.current.id,
      fromDay: pending.fromDay,
      detectedAt: finiteTimestamp(pending.detectedAt, now)
    };
  }

  if (state.current?.completedAt) {
    const completionEntry = state.history.find(
      (entry) =>
        entry.id === state.current.historyId &&
        entry.priorityId === state.current.id &&
        entry.outcome === "completed"
    );
    if (!completionEntry) {
      state.current.historyId = null;
      state.current.undoUntil = null;
      state.current.undoEvictedHistory = null;
    } else if (!canUndoCompletion(state, now)) {
      state.current.historyId = null;
      state.current.undoUntil = null;
      state.current.undoEvictedHistory = null;
    } else if (
      state.current.undoEvictedHistory &&
      state.history.some(
        (entry) => entry.id === state.current.undoEvictedHistory.id
      )
    ) {
      state.current.undoEvictedHistory = null;
    }
  }

  if (
    state.timer.status !== "idle" &&
    state.timer.priorityId !== state.current?.id
  ) {
    state.timer = createIdleTimer();
  }

  return state;
}

export const migrateState = sanitizeState;

function createPriority(input, now) {
  const title = cleanText(input?.title, MAX_TITLE_LENGTH);
  if (!title) {
    throw new Error("Choose the one thing that matters now.");
  }

  const deadline = DEADLINES.has(input?.deadline) ? input.deadline : "today";
  return {
    id: createId("priority"),
    title,
    why: cleanText(input?.why, MAX_WHY_LENGTH),
    deadline,
    dayKey: deadline === "today" ? localDayKey(now) : null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    undoUntil: null,
    historyId: null,
    undoEvictedHistory: null
  };
}

function historyEntryFor(priority, outcome, now) {
  return {
    id: createId("history"),
    priorityId: priority.id,
    title: priority.title,
    why: priority.why,
    deadline: priority.deadline,
    startedAt: priority.createdAt,
    endedAt: now,
    outcome
  };
}

function prependHistory(state, entry) {
  const nextHistory = [
    entry,
    ...state.history.filter((item) => item.id !== entry.id)
  ];
  state.history = nextHistory.slice(0, MAX_HISTORY);
  return nextHistory[MAX_HISTORY] ?? null;
}

function clearPriorityTimer(state) {
  if (state.timer.priorityId === state.current?.id) {
    state.timer = createIdleTimer();
  }
}

export function setPriority(stateValue, input, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.current) {
    throw new Error("Replace the current priority before choosing another.");
  }
  state.current = createPriority(input, now);
  state.rollover.pending = null;
  return state;
}

export function editPriority(stateValue, input, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (!state.current || state.current.completedAt) {
    throw new Error("There is no active priority to edit.");
  }

  const title = cleanText(input?.title, MAX_TITLE_LENGTH);
  if (!title) {
    throw new Error("Choose the one thing that matters now.");
  }
  const deadline = DEADLINES.has(input?.deadline) ? input.deadline : "today";
  state.current = {
    ...state.current,
    title,
    why: cleanText(input?.why, MAX_WHY_LENGTH),
    deadline,
    dayKey: deadline === "today" ? localDayKey(now) : null,
    updatedAt: now
  };
  state.rollover.pending = null;
  return state;
}

export function replacePriority(stateValue, input, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.current && !state.current.completedAt) {
    prependHistory(state, historyEntryFor(state.current, "replaced", now));
  }
  clearPriorityTimer(state);
  state.current = createPriority(input, now);
  state.rollover.pending = null;
  return state;
}

export function completePriority(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (!state.current || state.current.completedAt) {
    throw new Error("There is no active priority to complete.");
  }

  const entry = historyEntryFor(state.current, "completed", now);
  state.current.completedAt = now;
  state.current.updatedAt = now;
  state.current.undoUntil = now + UNDO_WINDOW_MS;
  state.current.historyId = entry.id;
  state.current.undoEvictedHistory = prependHistory(state, entry);
  clearPriorityTimer(state);
  state.rollover.pending = null;
  return state;
}

export function canUndoCompletion(stateValue, now = Date.now()) {
  const current = stateValue?.current;
  return Boolean(
    current?.completedAt &&
      Number.isFinite(current.undoUntil) &&
      current.undoUntil >= now
  );
}

export function undoCompletion(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (!canUndoCompletion(state, now)) {
    throw new Error("The undo window has ended.");
  }

  const historyId = state.current.historyId;
  const evictedHistory = state.current.undoEvictedHistory;
  state.history = state.history.filter((entry) => entry.id !== historyId);
  if (
    evictedHistory &&
    !state.history.some((entry) => entry.id === evictedHistory.id)
  ) {
    state.history.push(evictedHistory);
    state.history.sort((left, right) => right.endedAt - left.endedAt);
    state.history = state.history.slice(0, MAX_HISTORY);
  }
  state.current.completedAt = null;
  state.current.undoUntil = null;
  state.current.historyId = null;
  state.current.undoEvictedHistory = null;
  state.current.updatedAt = now;
  return state;
}

function archiveExpiredPriority(state, now) {
  prependHistory(state, historyEntryFor(state.current, "expired", now));
  clearPriorityTimer(state);
  state.current = null;
  state.rollover.pending = null;
}

export function applyDailyRollover(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  const currentDay = localDayKey(now);
  const priority = state.current;

  if (
    !priority ||
    priority.completedAt ||
    priority.deadline !== "today" ||
    priority.dayKey === currentDay
  ) {
    state.rollover.pending = null;
    return state;
  }

  if (state.settings.rolloverPolicy === "carry") {
    priority.dayKey = currentDay;
    priority.updatedAt = now;
    state.rollover.pending = null;
    return state;
  }

  if (state.settings.rolloverPolicy === "archive") {
    archiveExpiredPriority(state, now);
    return state;
  }

  state.rollover.pending = {
    priorityId: priority.id,
    fromDay: priority.dayKey,
    detectedAt: state.rollover.pending?.detectedAt ?? now
  };
  return state;
}

export function resolveDailyRollover(stateValue, decision, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (!state.current || !state.rollover.pending) {
    throw new Error("There is no daily priority waiting for a decision.");
  }

  if (decision === "carry") {
    state.current.dayKey = localDayKey(now);
    state.current.updatedAt = now;
    state.rollover.pending = null;
    return state;
  }
  if (decision === "archive") {
    archiveExpiredPriority(state, now);
    return state;
  }

  throw new Error("Choose whether to carry the priority forward or let it go.");
}

function timerMinutes(value, fallback) {
  return boundedInteger(
    value,
    fallback,
    MIN_TIMER_MINUTES,
    MAX_TIMER_MINUTES
  );
}

export function startTimer(
  stateValue,
  { mode = "focus", minutes } = {},
  now = Date.now()
) {
  const state = sanitizeState(stateValue, now);
  if (!state.current || state.current.completedAt) {
    throw new Error("Choose an active priority before starting a timer.");
  }
  if (["running", "paused"].includes(state.timer.status)) {
    throw new Error("A timer is already active.");
  }

  const normalizedMode = TIMER_MODES.has(mode) ? mode : "focus";
  const defaultMinutes =
    normalizedMode === "focus"
      ? state.settings.timer.focusMinutes
      : state.settings.timer.breakMinutes;
  const durationMs = timerMinutes(minutes, defaultMinutes) * 60_000;
  state.timer = {
    mode: normalizedMode,
    status: "running",
    priorityId: state.current.id,
    durationMs,
    remainingMs: durationMs,
    startedAt: now,
    endsAt: now + durationMs,
    finishedAt: null
  };
  return state;
}

export function pauseTimer(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.timer.status !== "running") {
    throw new Error("The timer is not running.");
  }

  const remainingMs = Math.max(0, state.timer.endsAt - now);
  if (!remainingMs) {
    state.timer.status = "finished";
    state.timer.remainingMs = 0;
    state.timer.endsAt = null;
    state.timer.finishedAt = now;
    return state;
  }

  state.timer.status = "paused";
  state.timer.remainingMs = remainingMs;
  state.timer.endsAt = null;
  return state;
}

export function resumeTimer(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.timer.status !== "paused" || state.timer.remainingMs <= 0) {
    throw new Error("The timer is not paused.");
  }

  state.timer.status = "running";
  state.timer.endsAt = now + state.timer.remainingMs;
  state.timer.finishedAt = null;
  return state;
}

export function finishTimer(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.timer.status !== "running" && state.timer.status !== "finished") {
    return state;
  }
  state.timer.status = "finished";
  state.timer.remainingMs = 0;
  state.timer.endsAt = null;
  state.timer.finishedAt ??= now;
  return state;
}

export function resetTimer(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  state.timer = createIdleTimer();
  return state;
}

export function getTimerRemainingMs(timer, now = Date.now()) {
  if (timer?.status === "running" && Number.isFinite(timer.endsAt)) {
    return Math.max(0, timer.endsAt - now);
  }
  return Math.max(0, Number(timer?.remainingMs) || 0);
}

export function formatTimer(timer, now = Date.now()) {
  const totalSeconds = Math.ceil(getTimerRemainingMs(timer, now) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function updateSettings(stateValue, settingsValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  state.settings = sanitizeSettings({
    ...state.settings,
    ...settingsValue,
    timer: {
      ...state.settings.timer,
      ...(settingsValue?.timer ?? {})
    },
    quickLinks:
      settingsValue?.quickLinks === undefined
        ? state.settings.quickLinks
        : settingsValue.quickLinks
  });
  return state;
}

export function clearHistory(stateValue, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  state.history = [];
  if (state.current?.completedAt) {
    state.current.historyId = null;
    state.current.undoUntil = null;
    state.current.undoEvictedHistory = null;
  }
  return state;
}

export function addQuickLink(stateValue, input, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (state.settings.quickLinks.length >= MAX_LINKS) {
    throw new Error(`One Thing keeps at most ${MAX_LINKS} quick links.`);
  }

  const url = normalizeQuickLinkUrl(input?.url);
  if (state.settings.quickLinks.some((link) => link.url === url)) {
    throw new Error("That URL is already in your quick links.");
  }

  return updateSettings(
    state,
    {
      quickLinks: [
        ...state.settings.quickLinks,
        {
          id: createId("link"),
          label: input?.label,
          url
        }
      ]
    },
    now
  );
}

export function editQuickLink(stateValue, id, input, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  const existing = state.settings.quickLinks.find((link) => link.id === id);
  if (!existing) {
    throw new Error("That quick link no longer exists.");
  }

  const url = normalizeQuickLinkUrl(input?.url);
  if (
    state.settings.quickLinks.some(
      (link) => link.id !== existing.id && link.url === url
    )
  ) {
    throw new Error("That URL is already in your quick links.");
  }

  return updateSettings(
    state,
    {
      quickLinks: state.settings.quickLinks.map((link) =>
        link.id === existing.id
          ? { ...link, label: input?.label, url }
          : link
      )
    },
    now
  );
}

export function removeQuickLink(stateValue, id, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  if (!state.settings.quickLinks.some((link) => link.id === id)) {
    throw new Error("That quick link no longer exists.");
  }
  return updateSettings(
    state,
    {
      quickLinks: state.settings.quickLinks.filter((link) => link.id !== id)
    },
    now
  );
}

function requireExpectedPriority(state, expectedPriorityId) {
  if (!expectedPriorityId || state.current?.id !== expectedPriorityId) {
    throw new Error(
      "The priority changed in another tab. Review the current state and try again."
    );
  }
}

function requireExpectedTimer(state, expectedStartedAt) {
  if (
    expectedStartedAt !== undefined &&
    state.timer.startedAt !== expectedStartedAt
  ) {
    throw new Error(
      "The timer changed in another tab. Review the current timer and try again."
    );
  }
}

export function reduceStateAction(stateValue, action, now = Date.now()) {
  if (!action || typeof action !== "object") {
    throw new Error("A valid One Thing action is required.");
  }

  const state = sanitizeState(stateValue, now);
  switch (action.type) {
    case "reconcile":
      return applyDailyRollover(state, now);
    case "priority-create":
      return setPriority(state, action.input, now);
    case "priority-edit":
      requireExpectedPriority(state, action.priorityId);
      return editPriority(state, action.input, now);
    case "priority-replace":
      requireExpectedPriority(state, action.priorityId);
      return replacePriority(state, action.input, now);
    case "priority-complete":
      requireExpectedPriority(state, action.priorityId);
      return completePriority(state, now);
    case "priority-undo":
      requireExpectedPriority(state, action.priorityId);
      return undoCompletion(state, now);
    case "rollover-resolve":
      requireExpectedPriority(state, action.priorityId);
      return resolveDailyRollover(state, action.decision, now);
    case "timer-start":
      requireExpectedPriority(state, action.priorityId);
      requireExpectedTimer(state, action.startedAt);
      if (state.timer.status !== action.status) {
        throw new Error(
          "The timer changed in another tab. Review the current timer and try again."
        );
      }
      return startTimer(state, { mode: action.mode }, now);
    case "timer-pause":
      requireExpectedPriority(state, action.priorityId);
      requireExpectedTimer(state, action.startedAt);
      return pauseTimer(state, now);
    case "timer-resume":
      requireExpectedPriority(state, action.priorityId);
      requireExpectedTimer(state, action.startedAt);
      return resumeTimer(state, now);
    case "timer-reset":
      requireExpectedPriority(state, action.priorityId);
      requireExpectedTimer(state, action.startedAt);
      return resetTimer(state, now);
    case "timer-finish":
      requireExpectedPriority(state, action.priorityId);
      if (
        state.timer.status === "running" &&
        state.timer.endsAt !== action.endsAt
      ) {
        throw new Error(
          "The timer changed in another tab. Review the current timer and try again."
        );
      }
      return state;
    case "settings-update":
      return updateSettings(state, action.patch, now);
    case "link-add":
      return addQuickLink(state, action.link, now);
    case "link-edit":
      return editQuickLink(state, action.id, action.link, now);
    case "link-remove":
      return removeQuickLink(state, action.id, now);
    case "history-clear":
      return clearHistory(state, now);
    case "state-replace":
      return sanitizeState(action.value, now);
    default:
      throw new Error("One Thing does not recognize that action.");
  }
}
