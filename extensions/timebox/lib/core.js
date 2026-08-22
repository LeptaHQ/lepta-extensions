export const STATE_KEY = "timeboxState";
export const SCHEDULED_EVENT_KEY = "timeboxScheduledEvent";
export const STATE_VERSION = 3;
export const MINUTES_PER_DAY = 24 * 60;
export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
export const MAX_BLOCKS = 5_000;
export const MAX_TEMPLATES = 100;
export const MAX_TEMPLATE_BLOCKS = 96;
export const BLOCK_COLORS = Object.freeze([
  "cyan",
  "magenta",
  "violet",
  "amber",
  "mint",
  "slate"
]);

export const DEFAULT_SETTINGS = Object.freeze({
  dayStart: 8 * 60,
  dayEnd: 18 * 60,
  gridMinutes: 30,
  overlapPolicy: "reject",
  remindersEnabled: true,
  reminderLeadMinutes: 5,
  notificationsEnabled: true,
  defaultDuration: 30,
  weekStarts: "monday",
  reducedMotion: false,
  theme: "system",
  rolloverIncomplete: false,
  retentionDays: 90
});

const GRID_SIZES = new Set([15, 30, 60]);
const OVERLAP_POLICIES = new Set(["reject", "allow"]);
const WEEK_STARTS = new Set(["monday", "sunday"]);
const THEMES = new Set(["system", "dark", "light"]);
const BLOCK_STATUSES = new Set(["planned", "active", "completed", "skipped"]);
const MAX_LABEL_LENGTH = 120;
const MAX_TAG_LENGTH = 32;
const MAX_TEMPLATE_NAME_LENGTH = 64;

export class TimeboxValidationError extends Error {
  constructor(errors) {
    super(errors[0]?.message ?? "The time block is invalid.");
    this.name = "TimeboxValidationError";
    this.errors = errors;
  }
}

export class TimeboxWallTimeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TimeboxWallTimeError";
    this.code = code;
  }
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function toFiniteInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) ? number : fallback;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = toFiniteInteger(value, fallback);
  return Math.min(maximum, Math.max(minimum, number));
}

function cleanText(value, maximumLength) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maximumLength);
}

function makeId(prefix) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveId(prefix, idFactory) {
  const generated = idFactory?.(prefix);
  return cleanText(generated, 160) || makeId(prefix);
}

export function getLocalTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    return "local";
  }
}

export function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year, month) {
  const lengths = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return lengths[month - 1] ?? 0;
}

export function parseDateKey(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1900 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    return null;
  }
  return { year, month, day };
}

export function isValidDateKey(value) {
  return Boolean(parseDateKey(value));
}

export function localDateKey(value = Date.now()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error("A valid date is required.");
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dateKeyToOrdinal(dateKey) {
  const parts = parseDateKey(dateKey);
  if (!parts) {
    throw new Error(`Invalid local date: ${String(dateKey)}`);
  }
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

export function ordinalToDateKey(ordinal) {
  const date = new Date(ordinal * DAY_MS);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
    date.getUTCDate()
  )}`;
}

export function addDays(dateKey, amount) {
  if (!Number.isInteger(amount)) {
    throw new Error("Day offsets must be whole numbers.");
  }
  return ordinalToDateKey(dateKeyToOrdinal(dateKey) + amount);
}

export function getWeekDateKeys(dateKey, weekStarts = "monday") {
  const ordinal = dateKeyToOrdinal(dateKey);
  const day = new Date(ordinal * DAY_MS).getUTCDay();
  const startOffset = weekStarts === "sunday" ? -day : -((day + 6) % 7);
  return Array.from({ length: 7 }, (_, index) =>
    ordinalToDateKey(ordinal + startOffset + index)
  );
}

export function parseTimeValue(value, { allowEndOfDay = false } = {}) {
  if (Number.isInteger(value)) {
    if (value >= 0 && value <= (allowEndOfDay ? MINUTES_PER_DAY : MINUTES_PER_DAY - 1)) {
      return value;
    }
    return null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59 || hour > 24 || (hour === 24 && minute !== 0)) {
    return null;
  }
  const total = hour * 60 + minute;
  if (total === MINUTES_PER_DAY && !allowEndOfDay) {
    return null;
  }
  return total;
}

export function formatTimeValue(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MINUTES_PER_DAY) {
    return "--:--";
  }
  if (minutes === MINUTES_PER_DAY) {
    return "24:00";
  }
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function formatMinutes(minutes) {
  const safeMinutes = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(safeMinutes / 60);
  const remainder = safeMinutes % 60;
  if (!hours) {
    return `${remainder}m`;
  }
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

function hasLocalWallComponents(date, parts, minute) {
  return (
    date.getFullYear() === parts.year &&
    date.getMonth() === parts.month - 1 &&
    date.getDate() === parts.day &&
    date.getHours() === Math.floor(minute / 60) &&
    date.getMinutes() === minute % 60
  );
}

export function resolveLocalWallTime(dateKey, minute) {
  const parts = parseDateKey(dateKey);
  if (!parts || !Number.isInteger(minute) || minute < 0 || minute > MINUTES_PER_DAY) {
    return { valid: false, ambiguous: false, timestamp: null, code: "invalid-time" };
  }
  if (minute === MINUTES_PER_DAY) {
    return resolveLocalWallTime(addDays(dateKey, 1), 0);
  }
  const date = new Date(
    parts.year,
    parts.month - 1,
    parts.day,
    Math.floor(minute / 60),
    minute % 60,
    0,
    0
  );
  const timestamp = date.getTime();
  if (!hasLocalWallComponents(date, parts, minute)) {
    return {
      valid: false,
      ambiguous: false,
      timestamp: null,
      code: "nonexistent-time"
    };
  }

  let ambiguous = false;
  for (let offset = 15; offset <= 180 && !ambiguous; offset += 15) {
    for (const direction of [-1, 1]) {
      const candidate = new Date(timestamp + direction * offset * MINUTE_MS);
      if (
        candidate.getTime() !== timestamp &&
        hasLocalWallComponents(candidate, parts, minute)
      ) {
        ambiguous = true;
        break;
      }
    }
  }
  return {
    valid: true,
    ambiguous,
    timestamp,
    code: ambiguous ? "ambiguous-time" : null
  };
}

export function dateMinuteToTimestamp(dateKey, minute) {
  const resolved = resolveLocalWallTime(dateKey, minute);
  if (!resolved.valid) {
    throw new TimeboxWallTimeError(
      resolved.code,
      resolved.code === "nonexistent-time"
        ? "That local time does not exist because the clock moves forward."
        : "A valid local date and minute are required."
    );
  }
  if (resolved.ambiguous) {
    throw new TimeboxWallTimeError(
      "ambiguous-time",
      "That local time occurs twice because the clock moves backward."
    );
  }
  return resolved.timestamp;
}

function resolveWorkdayBoundary(dateKey, minute, direction) {
  const direct = resolveLocalWallTime(dateKey, minute);
  if (direct.valid) {
    return { timestamp: direct.timestamp, adjusted: direct.ambiguous };
  }
  for (let offset = 1; offset <= MINUTES_PER_DAY; offset += 1) {
    const candidateMinute = minute + direction * offset;
    if (candidateMinute < 0 || candidateMinute > MINUTES_PER_DAY) {
      break;
    }
    const candidate = resolveLocalWallTime(dateKey, candidateMinute);
    if (candidate.valid && !candidate.ambiguous) {
      return { timestamp: candidate.timestamp, adjusted: true };
    }
  }
  throw new TimeboxWallTimeError(
    "invalid-workday-boundary",
    "This workday boundary cannot be resolved in the current local time zone."
  );
}

export function getBlockWindow(block) {
  const startAt = dateMinuteToTimestamp(block.date, block.startMinute);
  const endAt = dateMinuteToTimestamp(
    block.date,
    block.startMinute + block.duration
  );
  if (endAt - startAt !== block.duration * MINUTE_MS) {
    throw new TimeboxWallTimeError(
      "dst-transition",
      "This block crosses a daylight-saving clock change."
    );
  }
  return { startAt, endAt };
}

export function validateSettings(settings) {
  const errors = [];
  if (!Number.isInteger(settings?.dayStart) || settings.dayStart < 0 || settings.dayStart >= MINUTES_PER_DAY) {
    errors.push({ code: "day-start", message: "Workday start must be a valid time." });
  }
  if (!Number.isInteger(settings?.dayEnd) || settings.dayEnd <= 0 || settings.dayEnd > MINUTES_PER_DAY) {
    errors.push({ code: "day-end", message: "Workday end must be a valid time." });
  }
  if (
    Number.isInteger(settings?.dayStart) &&
    Number.isInteger(settings?.dayEnd) &&
    settings.dayStart >= settings.dayEnd
  ) {
    errors.push({ code: "day-order", message: "Workday end must be after its start." });
  }
  if (!GRID_SIZES.has(settings?.gridMinutes)) {
    errors.push({ code: "grid", message: "Grid size must be 15, 30, or 60 minutes." });
  }
  if (!OVERLAP_POLICIES.has(settings?.overlapPolicy)) {
    errors.push({ code: "overlap-policy", message: "Choose whether overlaps are allowed." });
  }
  if (
    !Number.isInteger(settings?.defaultDuration) ||
    settings.defaultDuration < 1 ||
    settings.defaultDuration > MINUTES_PER_DAY
  ) {
    errors.push({
      code: "default-duration",
      message: "Default block duration must be between 1 and 1,440 minutes."
    });
  }
  if (
    !Number.isInteger(settings?.reminderLeadMinutes) ||
    settings.reminderLeadMinutes < 0 ||
    settings.reminderLeadMinutes > 120
  ) {
    errors.push({
      code: "reminder-lead",
      message: "Reminder lead time must be between 0 and 120 minutes."
    });
  }
  if (!WEEK_STARTS.has(settings?.weekStarts)) {
    errors.push({ code: "week-start", message: "Week start must be Monday or Sunday." });
  }
  if (!THEMES.has(settings?.theme)) {
    errors.push({ code: "theme", message: "Theme must be system, dark, or light." });
  }
  if (
    !Number.isInteger(settings?.retentionDays) ||
    settings.retentionDays < 7 ||
    settings.retentionDays > 365
  ) {
    errors.push({
      code: "retention",
      message: "Past-day retention must be between 7 and 365 days."
    });
  }
  return errors;
}

export function normalizeSettings(value = {}) {
  const rawDayStart = value.dayStart ?? value.workdayStart;
  const rawDayEnd = value.dayEnd ?? value.workdayEnd;
  const dayStart = parseTimeValue(rawDayStart) ?? DEFAULT_SETTINGS.dayStart;
  const dayEnd =
    parseTimeValue(rawDayEnd, { allowEndOfDay: true }) ?? DEFAULT_SETTINGS.dayEnd;
  const normalized = {
    dayStart,
    dayEnd,
    gridMinutes: GRID_SIZES.has(Number(value.gridMinutes))
      ? Number(value.gridMinutes)
      : DEFAULT_SETTINGS.gridMinutes,
    overlapPolicy: OVERLAP_POLICIES.has(value.overlapPolicy)
      ? value.overlapPolicy
      : value.allowOverlaps === true
        ? "allow"
        : DEFAULT_SETTINGS.overlapPolicy,
    remindersEnabled:
      typeof value.remindersEnabled === "boolean"
        ? value.remindersEnabled
        : DEFAULT_SETTINGS.remindersEnabled,
    reminderLeadMinutes: boundedInteger(
      value.reminderLeadMinutes,
      DEFAULT_SETTINGS.reminderLeadMinutes,
      0,
      120
    ),
    notificationsEnabled:
      typeof value.notificationsEnabled === "boolean"
        ? value.notificationsEnabled
        : DEFAULT_SETTINGS.notificationsEnabled,
    defaultDuration: boundedInteger(
      value.defaultDuration,
      DEFAULT_SETTINGS.defaultDuration,
      1,
      MINUTES_PER_DAY
    ),
    weekStarts: WEEK_STARTS.has(value.weekStarts)
      ? value.weekStarts
      : DEFAULT_SETTINGS.weekStarts,
    reducedMotion:
      typeof value.reducedMotion === "boolean"
        ? value.reducedMotion
        : DEFAULT_SETTINGS.reducedMotion,
    theme: THEMES.has(value.theme) ? value.theme : DEFAULT_SETTINGS.theme,
    rolloverIncomplete:
      typeof value.rolloverIncomplete === "boolean"
        ? value.rolloverIncomplete
        : DEFAULT_SETTINGS.rolloverIncomplete,
    retentionDays: boundedInteger(
      value.retentionDays,
      DEFAULT_SETTINGS.retentionDays,
      7,
      365
    )
  };
  if (normalized.dayStart >= normalized.dayEnd) {
    normalized.dayStart = DEFAULT_SETTINGS.dayStart;
    normalized.dayEnd = DEFAULT_SETTINGS.dayEnd;
  }
  return normalized;
}

export function blocksOverlap(left, right) {
  if (!left || !right || left.date !== right.date) {
    return false;
  }
  const leftEnd = left.startMinute + left.duration;
  const rightEnd = right.startMinute + right.duration;
  return left.startMinute < rightEnd && right.startMinute < leftEnd;
}

export function findOverlaps(block, existingBlocks, ignoreId = null) {
  return existingBlocks.filter(
    (candidate) =>
      candidate.id !== ignoreId &&
      candidate.id !== block.id &&
      candidate.status !== "skipped" &&
      blocksOverlap(block, candidate)
  );
}

export function validateBlock(
  block,
  settings = DEFAULT_SETTINGS,
  existingBlocks = [],
  ignoreId = null
) {
  const errors = [];
  if (!isValidDateKey(block?.date)) {
    errors.push({
      code: "date",
      message: "Choose a real local calendar date in YYYY-MM-DD form."
    });
  }
  if (!cleanText(block?.label, MAX_LABEL_LENGTH)) {
    errors.push({ code: "label", message: "Give the block a label." });
  }
  if (
    !Number.isInteger(block?.startMinute) ||
    block.startMinute < 0 ||
    block.startMinute >= MINUTES_PER_DAY
  ) {
    errors.push({ code: "start", message: "Choose a valid start time." });
  }
  if (
    !Number.isInteger(block?.duration) ||
    block.duration < 1 ||
    block.duration > MINUTES_PER_DAY
  ) {
    errors.push({
      code: "duration",
      message: "Duration must be between 1 and 1,440 minutes."
    });
  }

  const hasTime =
    Number.isInteger(block?.startMinute) &&
    Number.isInteger(block?.duration) &&
    block.startMinute >= 0 &&
    block.duration > 0;
  if (hasTime && block.startMinute + block.duration > MINUTES_PER_DAY) {
    errors.push({
      code: "midnight",
      message: "Blocks cannot cross the local midnight boundary."
    });
  }
  if (hasTime && block.startMinute < settings.dayStart) {
    errors.push({
      code: "workday-start",
      message: `Block starts before the workday at ${formatTimeValue(settings.dayStart)}.`
    });
  }
  if (hasTime && block.startMinute + block.duration > settings.dayEnd) {
    errors.push({
      code: "workday-end",
      message: `Block ends after the workday at ${formatTimeValue(settings.dayEnd)}.`
    });
  }

  if (
    hasTime &&
    isValidDateKey(block?.date) &&
    block.startMinute + block.duration <= MINUTES_PER_DAY
  ) {
    const start = resolveLocalWallTime(block.date, block.startMinute);
    const end = resolveLocalWallTime(
      block.date,
      block.startMinute + block.duration
    );
    if (!start.valid || !end.valid) {
      errors.push({
        code: "nonexistent-time",
        message:
          "This block uses a local time skipped by a daylight-saving clock change."
      });
    } else if (start.ambiguous || end.ambiguous) {
      errors.push({
        code: "ambiguous-time",
        message:
          "This block uses a local time that occurs twice during a daylight-saving clock change."
      });
    } else if (
      end.timestamp - start.timestamp !== block.duration * MINUTE_MS
    ) {
      errors.push({
        code: "dst-transition",
        message:
          "Blocks cannot cross a daylight-saving clock change; choose times on one side of it."
      });
    }
  }

  const overlapIds =
    errors.length === 0
      ? findOverlaps(block, existingBlocks, ignoreId).map((candidate) => candidate.id)
      : [];
  if (
    overlapIds.length &&
    block.status !== "skipped" &&
    settings.overlapPolicy === "reject"
  ) {
    errors.push({
      code: "overlap",
      message: `This block overlaps ${overlapIds.length === 1 ? "another block" : `${overlapIds.length} blocks`}.`
    });
  }

  return { valid: errors.length === 0, errors, overlapIds };
}

function normalizeBlockInput(input, now, idFactory) {
  return {
    id: cleanText(input?.id, 160) || resolveId("block", idFactory),
    date: cleanText(input?.date, 10),
    startMinute:
      parseTimeValue(input?.startMinute ?? input?.start) ??
      toFiniteInteger(input?.startMinute, Number.NaN),
    duration: toFiniteInteger(
      input?.duration,
      Number.isInteger(parseTimeValue(input?.end, { allowEndOfDay: true })) &&
        Number.isInteger(parseTimeValue(input?.startMinute ?? input?.start))
        ? parseTimeValue(input.end, { allowEndOfDay: true }) -
            parseTimeValue(input.startMinute ?? input.start)
        : Number.NaN
    ),
    label: cleanText(input?.label ?? input?.title, MAX_LABEL_LENGTH),
    tag: cleanText(input?.tag, MAX_TAG_LENGTH),
    color: BLOCK_COLORS.includes(input?.color) ? input.color : BLOCK_COLORS[0],
    status: BLOCK_STATUSES.has(input?.status) ? input.status : "planned",
    createdAt: Number.isFinite(input?.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input?.updatedAt) ? input.updatedAt : now,
    startedAt: Number.isFinite(input?.startedAt) ? input.startedAt : null,
    completedAt: Number.isFinite(input?.completedAt) ? input.completedAt : null,
    rolledFromId: cleanText(input?.rolledFromId, 160) || null
  };
}

export function createBlock(
  input,
  settings = DEFAULT_SETTINGS,
  existingBlocks = [],
  { now = Date.now(), idFactory } = {}
) {
  const block = normalizeBlockInput(input, now, idFactory);
  const result = validateBlock(block, settings, existingBlocks);
  if (!result.valid) {
    throw new TimeboxValidationError(result.errors);
  }
  return block;
}

export function updateBlockRecord(
  current,
  changes,
  settings = DEFAULT_SETTINGS,
  existingBlocks = [],
  { now = Date.now() } = {}
) {
  if (!current?.id) {
    throw new Error("The block to update no longer exists.");
  }
  const block = normalizeBlockInput(
    {
      ...current,
      ...changes,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: now
    },
    now
  );
  const result = validateBlock(block, settings, existingBlocks, current.id);
  if (!result.valid) {
    throw new TimeboxValidationError(result.errors);
  }
  return block;
}

export function findAvailableStart(
  duration,
  date,
  settings,
  existingBlocks,
  preferredStart = settings.dayStart
) {
  const latestStart = settings.dayEnd - duration;
  if (latestStart < settings.dayStart) {
    return null;
  }
  if (settings.overlapPolicy === "allow") {
    return Math.min(latestStart, Math.max(settings.dayStart, preferredStart));
  }
  const step = settings.gridMinutes;
  const candidates = [];
  for (
    let minute = Math.max(settings.dayStart, preferredStart);
    minute <= latestStart;
    minute += step
  ) {
    candidates.push(minute);
  }
  for (let minute = settings.dayStart; minute < preferredStart && minute <= latestStart; minute += step) {
    candidates.push(minute);
  }
  return (
    candidates.find((startMinute) => {
      const draft = { date, startMinute, duration };
      return !existingBlocks.some(
        (block) => block.status !== "skipped" && blocksOverlap(draft, block)
      );
    }) ?? null
  );
}

export function duplicateBlock(
  source,
  settings,
  existingBlocks,
  { now = Date.now(), idFactory } = {}
) {
  const preferredStart =
    settings.overlapPolicy === "allow"
      ? source.startMinute
      : source.startMinute + source.duration;
  const startMinute = findAvailableStart(
    source.duration,
    source.date,
    settings,
    existingBlocks,
    preferredStart
  );
  if (startMinute === null) {
    throw new TimeboxValidationError([
      {
        code: "no-space",
        message: "There is no open space in this workday for the duplicate."
      }
    ]);
  }
  return createBlock(
    {
      ...source,
      id: null,
      startMinute,
      status: "planned",
      startedAt: null,
      completedAt: null,
      rolledFromId: null,
      createdAt: now,
      updatedAt: now
    },
    settings,
    existingBlocks,
    { now, idFactory }
  );
}

function sanitizeTemplateBlock(raw, index) {
  const startMinute = parseTimeValue(raw?.startMinute ?? raw?.start);
  const duration = toFiniteInteger(raw?.duration, Number.NaN);
  if (
    !Number.isInteger(startMinute) ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    startMinute + duration > MINUTES_PER_DAY
  ) {
    return null;
  }
  const label = cleanText(raw?.label ?? raw?.title, MAX_LABEL_LENGTH);
  if (!label) {
    return null;
  }
  return {
    id: cleanText(raw?.id, 160) || `template-block-${index}`,
    startMinute,
    duration,
    label,
    tag: cleanText(raw?.tag, MAX_TAG_LENGTH),
    color: BLOCK_COLORS.includes(raw?.color) ? raw.color : BLOCK_COLORS[0]
  };
}

export function createTemplate(
  name,
  blocks,
  { now = Date.now(), idFactory } = {}
) {
  const cleanName = cleanText(name, MAX_TEMPLATE_NAME_LENGTH);
  if (!cleanName) {
    throw new Error("Give the template a name.");
  }
  const templateBlocks = blocks
    .slice(0, MAX_TEMPLATE_BLOCKS)
    .map((block, index) => sanitizeTemplateBlock(block, index))
    .filter(Boolean);
  if (!templateBlocks.length) {
    throw new Error("Add at least one block before saving a template.");
  }
  return {
    id: resolveId("template", idFactory),
    name: cleanName,
    createdAt: now,
    blocks: templateBlocks
  };
}

export function instantiateTemplate(
  template,
  date,
  settings,
  existingBlocks,
  { now = Date.now(), idFactory } = {}
) {
  if (!isValidDateKey(date)) {
    throw new Error("Choose a valid date for the template.");
  }
  const additions = [];
  for (const source of template?.blocks ?? []) {
    additions.push(
      createBlock(
        {
          ...source,
          id: null,
          date,
          status: "planned",
          createdAt: now,
          updatedAt: now
        },
        settings,
        [...existingBlocks, ...additions],
        { now, idFactory }
      )
    );
  }
  if (!additions.length) {
    throw new Error("This template has no usable blocks.");
  }
  return additions;
}

export function instantiateTemplateWithReport(
  template,
  date,
  settings,
  existingBlocks,
  { now = Date.now(), idFactory } = {}
) {
  if (!isValidDateKey(date)) {
    throw new Error("Choose a valid date for the template.");
  }
  const additions = [];
  const skipped = [];
  for (const source of template?.blocks ?? []) {
    try {
      additions.push(
        createBlock(
          {
            ...source,
            id: null,
            date,
            status: "planned",
            createdAt: now,
            updatedAt: now
          },
          settings,
          [...existingBlocks, ...additions],
          { now, idFactory }
        )
      );
    } catch (error) {
      if (
        error instanceof TimeboxValidationError &&
        error.errors.every((entry) => entry.code === "overlap")
      ) {
        skipped.push({
          label: cleanText(source?.label, MAX_LABEL_LENGTH) || "Untitled block",
          reason: error.message
        });
        continue;
      }
      throw error;
    }
  }
  if (!additions.length && !skipped.length) {
    throw new Error("This template has no usable blocks.");
  }
  return { additions, skipped };
}

export function copyBlocksToDate(
  sourceBlocks,
  targetDate,
  settings,
  existingBlocks,
  options = {}
) {
  return instantiateTemplate(
    {
      blocks: sourceBlocks.map((block) => ({
        startMinute: block.startMinute,
        duration: block.duration,
        label: block.label,
        tag: block.tag,
        color: block.color
      }))
    },
    targetDate,
    settings,
    existingBlocks,
    options
  );
}

export function copyBlocksToDateWithReport(
  sourceBlocks,
  targetDate,
  settings,
  existingBlocks,
  options = {}
) {
  return instantiateTemplateWithReport(
    {
      blocks: sourceBlocks.map((block) => ({
        startMinute: block.startMinute,
        duration: block.duration,
        label: block.label,
        tag: block.tag,
        color: block.color
      }))
    },
    targetDate,
    settings,
    existingBlocks,
    options
  );
}

export function getBlocksForDate(blocks, date) {
  return blocks
    .filter((block) => block.date === date)
    .sort(
      (left, right) =>
        left.startMinute - right.startMinute ||
        left.duration - right.duration ||
        left.createdAt - right.createdAt
    );
}

export function getTimelineContext(state, now = Date.now()) {
  const date = localDateKey(now);
  const candidates = [];
  const invalidBlocks = [];
  for (const block of getBlocksForDate(state.blocks, date)) {
    if (block.status !== "planned" && block.status !== "active") {
      continue;
    }
    try {
      candidates.push({ block, ...getBlockWindow(block) });
    } catch (error) {
      invalidBlocks.push({ block, reason: error.message });
    }
  }
  const current =
    candidates
      .filter(
        (item) =>
          (item.block.status === "active" &&
            Number.isFinite(item.block.startedAt) &&
            item.block.startedAt <= now) ||
          (item.startAt <= now && now < item.endAt)
      )
      .sort(
        (left, right) =>
          Number(right.block.status === "active") - Number(left.block.status === "active") ||
          left.startAt - right.startAt
      )[0] ?? null;
  const next =
    candidates
      .filter((item) => item.startAt > now && item.block.id !== current?.block.id)
      .sort((left, right) => left.startAt - right.startAt)[0] ?? null;
  const startBoundary = resolveWorkdayBoundary(
    date,
    state.settings.dayStart,
    1
  );
  const endBoundary = resolveWorkdayBoundary(date, state.settings.dayEnd, -1);
  const dayStartAt = startBoundary.timestamp;
  const dayEndAt = endBoundary.timestamp;
  const phase =
    now < dayStartAt ? "before-workday" : now >= dayEndAt ? "after-workday" : "workday";
  const freeStartAt = Math.max(now, dayStartAt);
  const freeUntil = current
    ? null
    : freeStartAt < dayEndAt
      ? Math.min(next?.startAt ?? dayEndAt, dayEndAt)
      : null;
  return {
    date,
    current,
    next,
    phase,
    dayStartAt,
    dayEndAt,
    freeStartAt: freeUntil ? freeStartAt : null,
    freeUntil,
    freeMinutes: freeUntil
      ? Math.max(0, Math.ceil((freeUntil - freeStartAt) / MINUTE_MS))
      : 0,
    invalidBlocks,
    boundaryWarnings:
      startBoundary.adjusted || endBoundary.adjusted
        ? [
            "Workday bounds were adjusted around a daylight-saving clock change."
          ]
        : []
  };
}

export function setBlockStatus(block, status, now = Date.now()) {
  if (!BLOCK_STATUSES.has(status)) {
    throw new Error("Choose a valid block status.");
  }
  return {
    ...block,
    status,
    startedAt:
      status === "active"
        ? block.status === "active"
          ? block.startedAt ?? now
          : now
        : status === "planned"
          ? null
          : block.startedAt,
    completedAt: status === "completed" ? now : null,
    updatedAt: now
  };
}

export function getWeekSummary(state, date) {
  return getWeekDateKeys(date, state.settings.weekStarts).map((day) => {
    const blocks = getBlocksForDate(state.blocks, day);
    return {
      date: day,
      blockCount: blocks.length,
      plannedMinutes: blocks
        .filter((block) => block.status !== "skipped")
        .reduce((total, block) => total + block.duration, 0),
      completedMinutes: blocks
        .filter((block) => block.status === "completed")
        .reduce((total, block) => total + block.duration, 0)
    };
  });
}

function eventPriority(kind) {
  return { reminder: 0, start: 1, end: 2, rollover: 3 }[kind] ?? 9;
}

function scheduleToken(when, events) {
  const value = JSON.stringify({ when, events });
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${when.toString(36)}-${(hash >>> 0).toString(36)}`;
}

export function selectNextEventBatch(state, now = Date.now()) {
  const events = [];
  for (const block of state.blocks) {
    if (block.status !== "planned" && block.status !== "active") {
      continue;
    }
    let startAt;
    let endAt;
    try {
      ({ startAt, endAt } = getBlockWindow(block));
    } catch {
      continue;
    }
    if (
      block.status === "planned" &&
      state.settings.remindersEnabled &&
      state.settings.reminderLeadMinutes > 0
    ) {
      const reminderAt =
        startAt - state.settings.reminderLeadMinutes * MINUTE_MS;
      if (reminderAt > now) {
        events.push({
          kind: "reminder",
          blockId: block.id,
          date: block.date,
          when: reminderAt
        });
      }
    }
    if (block.status === "planned" && startAt > now) {
      events.push({ kind: "start", blockId: block.id, date: block.date, when: startAt });
    }
    if (endAt > now) {
      events.push({ kind: "end", blockId: block.id, date: block.date, when: endAt });
    }
  }

  if (state.settings.rolloverIncomplete) {
    const tomorrow = addDays(localDateKey(now), 1);
    try {
      events.push({
        kind: "rollover",
        blockId: null,
        date: tomorrow,
        when: dateMinuteToTimestamp(tomorrow, 0) + 1_000
      });
    } catch {
      // The periodic time-zone alarm will retry maintenance after the transition.
    }
  }

  events.sort(
    (left, right) =>
      left.when - right.when ||
      eventPriority(left.kind) - eventPriority(right.kind) ||
      String(left.blockId).localeCompare(String(right.blockId))
  );
  if (!events.length) {
    return null;
  }
  const when = events[0].when;
  const dueEvents = events.filter((event) => event.when === when);
  return {
    when,
    token: scheduleToken(when, dueEvents),
    events: dueEvents
  };
}

export function selectNextEvent(state, now = Date.now()) {
  return selectNextEventBatch(state, now)?.events[0] ?? null;
}

function sanitizeStoredBlock(raw, fallbackDate, index, now) {
  const date = cleanText(raw?.date ?? fallbackDate, 10);
  const startMinute = parseTimeValue(raw?.startMinute ?? raw?.start);
  const parsedEnd = parseTimeValue(raw?.end, { allowEndOfDay: true });
  const duration = toFiniteInteger(
    raw?.duration,
    Number.isInteger(startMinute) && Number.isInteger(parsedEnd)
      ? parsedEnd - startMinute
      : Number.NaN
  );
  const label = cleanText(raw?.label ?? raw?.title, MAX_LABEL_LENGTH);
  if (
    !isValidDateKey(date) ||
    !Number.isInteger(startMinute) ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    startMinute + duration > MINUTES_PER_DAY ||
    !label
  ) {
    return null;
  }
  return {
    id: cleanText(raw?.id, 160) || `recovered-block-${index}-${date}-${startMinute}`,
    date,
    startMinute,
    duration,
    label,
    tag: cleanText(raw?.tag, MAX_TAG_LENGTH),
    color: BLOCK_COLORS.includes(raw?.color) ? raw.color : BLOCK_COLORS[0],
    status: BLOCK_STATUSES.has(raw?.status)
      ? raw.status
      : raw?.completed === true
        ? "completed"
        : "planned",
    createdAt: Number.isFinite(raw?.createdAt) ? raw.createdAt : now,
    updatedAt: Number.isFinite(raw?.updatedAt) ? raw.updatedAt : now,
    startedAt: Number.isFinite(raw?.startedAt) ? raw.startedAt : null,
    completedAt: Number.isFinite(raw?.completedAt) ? raw.completedAt : null,
    rolledFromId: cleanText(raw?.rolledFromId, 160) || null
  };
}

function collectStoredBlocks(value) {
  if (Array.isArray(value?.blocks)) {
    return value.blocks.map((block) => ({ block, fallbackDate: null }));
  }
  if (value?.days && typeof value.days === "object") {
    return Object.entries(value.days).flatMap(([date, day]) => {
      const blocks = Array.isArray(day) ? day : day?.blocks;
      return Array.isArray(blocks)
        ? blocks.map((block) => ({ block, fallbackDate: date }))
        : [];
    });
  }
  return [];
}

function sanitizeTemplate(raw, index, now) {
  const name = cleanText(raw?.name, MAX_TEMPLATE_NAME_LENGTH);
  const blocks = Array.isArray(raw?.blocks)
    ? raw.blocks
        .slice(0, MAX_TEMPLATE_BLOCKS)
        .map((block, blockIndex) => sanitizeTemplateBlock(block, blockIndex))
        .filter(Boolean)
    : [];
  if (!name || !blocks.length) {
    return null;
  }
  return {
    id: cleanText(raw?.id, 160) || `recovered-template-${index}`,
    name,
    createdAt: Number.isFinite(raw?.createdAt) ? raw.createdAt : now,
    blocks
  };
}

export function createDefaultState(now = Date.now()) {
  return {
    version: STATE_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    blocks: [],
    templates: [],
    meta: {
      createdAt: now,
      updatedAt: now,
      lastMaintenanceDate: null,
      timeZone: getLocalTimeZone()
    }
  };
}

export function sanitizeStateWithReport(value, { now = Date.now() } = {}) {
  const state = createDefaultState(now);
  const warnings = [];
  if (!value || typeof value !== "object") {
    return { state, warnings };
  }
  state.settings = normalizeSettings(value.settings ?? value.preferences ?? {});

  const seenBlockIds = new Set();
  const storedBlocks = collectStoredBlocks(value).slice(0, MAX_BLOCKS);
  storedBlocks.forEach(({ block, fallbackDate }, index) => {
    const sanitized = sanitizeStoredBlock(block, fallbackDate, index, now);
    if (!sanitized) {
      warnings.push(`Skipped invalid block ${index + 1}.`);
      return;
    }
    if (seenBlockIds.has(sanitized.id)) {
      sanitized.id = `recovered-duplicate-${index}-${sanitized.id}`;
      warnings.push(`Recovered duplicate block ID at item ${index + 1}.`);
    }
    seenBlockIds.add(sanitized.id);
    state.blocks.push(sanitized);
  });

  const seenTemplateIds = new Set();
  const rawTemplates = Array.isArray(value.templates)
    ? value.templates.slice(0, MAX_TEMPLATES)
    : [];
  rawTemplates.forEach((template, index) => {
    const sanitized = sanitizeTemplate(template, index, now);
    if (!sanitized) {
      warnings.push(`Skipped invalid template ${index + 1}.`);
      return;
    }
    if (seenTemplateIds.has(sanitized.id)) {
      sanitized.id = `recovered-template-duplicate-${index}`;
      warnings.push(`Recovered duplicate template ID at item ${index + 1}.`);
    }
    seenTemplateIds.add(sanitized.id);
    state.templates.push(sanitized);
  });

  state.meta = {
    createdAt: Number.isFinite(value.meta?.createdAt) ? value.meta.createdAt : now,
    updatedAt: Number.isFinite(value.meta?.updatedAt) ? value.meta.updatedAt : now,
    lastMaintenanceDate: isValidDateKey(value.meta?.lastMaintenanceDate)
      ? value.meta.lastMaintenanceDate
      : null,
    timeZone: cleanText(value.meta?.timeZone, 100) || getLocalTimeZone()
  };
  if (value.version !== STATE_VERSION) {
    warnings.push(`Migrated Timebox state to version ${STATE_VERSION}.`);
  }
  return { state, warnings };
}

export function sanitizeState(value, options) {
  return sanitizeStateWithReport(value, options).state;
}

export function rolloverIncompleteBlocks(
  inputState,
  targetDate,
  { now = Date.now(), idFactory } = {}
) {
  const state = sanitizeState(inputState, { now });
  if (!state.settings.rolloverIncomplete || !isValidDateKey(targetDate)) {
    return { state, added: [], skipped: [] };
  }
  const sourceDate = addDays(targetDate, -1);
  const existing = getBlocksForDate(state.blocks, targetDate);
  const alreadyRolled = new Set(
    existing.map((block) => block.rolledFromId).filter(Boolean)
  );
  const added = [];
  const skipped = [];

  for (const source of getBlocksForDate(state.blocks, sourceDate)) {
    if (
      (source.status !== "planned" && source.status !== "active") ||
      alreadyRolled.has(source.id)
    ) {
      continue;
    }
    try {
      const rolled = createBlock(
        {
          ...source,
          id: null,
          date: targetDate,
          status: "planned",
          startedAt: null,
          completedAt: null,
          rolledFromId: source.id,
          createdAt: now,
          updatedAt: now
        },
        state.settings,
        [...existing, ...added],
        { now, idFactory }
      );
      added.push(rolled);
      alreadyRolled.add(source.id);
    } catch (error) {
      skipped.push({ sourceId: source.id, reason: error.message });
    }
  }
  state.blocks.push(...added);
  if (added.length) {
    state.meta.updatedAt = now;
  }
  return { state, added, skipped };
}

export function pruneRetainedDays(inputState, today = localDateKey(), now = Date.now()) {
  const state = sanitizeState(inputState, { now });
  const cutoff = dateKeyToOrdinal(today) - state.settings.retentionDays;
  const removed = state.blocks.filter(
    (block) => dateKeyToOrdinal(block.date) < cutoff
  );
  state.blocks = state.blocks.filter(
    (block) => dateKeyToOrdinal(block.date) >= cutoff
  );
  if (removed.length) {
    state.meta.updatedAt = now;
  }
  return { state, removed };
}

export function applyMaintenance(inputState, now = Date.now(), options = {}) {
  const today = localDateKey(now);
  let state = sanitizeState(inputState, { now });
  const previousMaintenanceDate = state.meta.lastMaintenanceDate;
  const previousTimeZone = state.meta.timeZone;
  let rolled = [];
  let skipped = [];
  if (state.meta.lastMaintenanceDate !== today) {
    const result = rolloverIncompleteBlocks(state, today, {
      now,
      idFactory: options.idFactory
    });
    state = result.state;
    rolled = result.added;
    skipped = result.skipped;
  }
  const retention = pruneRetainedDays(state, today, now);
  state = retention.state;
  state.meta.lastMaintenanceDate = today;
  state.meta.timeZone = getLocalTimeZone();
  if (
    rolled.length ||
    retention.removed.length ||
    previousMaintenanceDate !== today ||
    previousTimeZone !== state.meta.timeZone
  ) {
    state.meta.updatedAt = now;
  }
  return { state, rolled, skipped, removed: retention.removed };
}

export function createExportPayload(state, now = Date.now()) {
  return {
    format: "timebox-export",
    exportedAt: new Date(now).toISOString(),
    state: sanitizeState(state, { now })
  };
}

export function importStatePayload(payload, now = Date.now()) {
  if (!payload || typeof payload !== "object") {
    throw new Error("The selected file is not valid Timebox JSON.");
  }
  const candidate = payload.format === "timebox-export" ? payload.state : payload;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    (!Array.isArray(candidate.blocks) &&
      !(candidate.days && typeof candidate.days === "object"))
  ) {
    throw new Error("The selected file does not contain Timebox data.");
  }
  if (Number(candidate.version) > STATE_VERSION) {
    throw new Error("This Timebox export was created by a newer version.");
  }
  return sanitizeStateWithReport(candidate, { now });
}
