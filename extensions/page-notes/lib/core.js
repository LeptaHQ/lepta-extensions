export const STATE_KEY = "pageNotesState";
export const STATE_VERSION = 3;
export const MAX_ENTRIES = 300;
export const MAX_NOTE_LENGTH = 8_000;
export const MAX_HIGHLIGHT_LENGTH = 2_000;
export const MAX_TITLE_LENGTH = 300;
export const MAX_URL_LENGTH = 4_096;
export const MAX_TAGS = 12;
export const MAX_TAG_LENGTH = 32;
export const MAX_CATEGORY_LENGTH = 40;
export const MAX_CONTEXT_LENGTH = 64;
export const MAX_STATE_BYTES = 4 * 1024 * 1024;
export const DOCUMENT_RESOLUTION_TTL_MS = 30 * 60 * 1000;
export const TAB_NAVIGATION_FRAME_ID = 2_147_483_647;
const MAX_DOCUMENT_RESOLUTION_REPORTS = 500;
const MAX_DOCUMENT_RESOLUTION_BYTES = 700_000;
const TEXT_ENCODER = new TextEncoder();

export const COLORS = Object.freeze([
  { id: "amber", label: "Amber" },
  { id: "cobalt", label: "Cobalt" },
  { id: "rose", label: "Rose" },
  { id: "mint", label: "Mint" }
]);

export const CATEGORIES = Object.freeze([
  { id: "general", label: "General" },
  { id: "idea", label: "Idea" },
  { id: "reference", label: "Reference" },
  { id: "work", label: "Work" },
  { id: "personal", label: "Personal" }
]);

const COLOR_IDS = new Set(COLORS.map((color) => color.id));
const CATEGORY_IDS = new Set(CATEGORIES.map((category) => category.id));
const encoder = new TextEncoder();
const MAX_REASONABLE_TIMESTAMP = Date.UTC(3000, 0, 1);

function cleanString(value, maxLength, { trim = true } = {}) {
  const text = String(value ?? "").slice(0, maxLength);
  return trim ? text.trim() : text;
}

function cleanTimestamp(value, fallback) {
  return Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_REASONABLE_TIMESTAMP
    ? Math.floor(value)
    : fallback;
}

function createRecoveredId(kind, index, now) {
  return `recovered-${kind}-${now}-${index}`;
}

export function createId(prefix = "entry") {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function isSupportedPageUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    return ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizeHostname(hostname) {
  const normalized = cleanString(hostname, 253).toLowerCase();
  if (normalized.endsWith(".") && !normalized.endsWith("].")) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

export function getPageIdentity(rawUrl, rawTitle = "") {
  if (!isSupportedPageUrl(rawUrl)) {
    throw new Error("Page Notes works on regular http and https pages.");
  }

  const parsed = new URL(rawUrl);
  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  parsed.hostname = normalizeHostname(parsed.hostname);

  const canonicalUrl = parsed.href;
  if (canonicalUrl.length > MAX_URL_LENGTH) {
    throw new Error("This page URL is too long to save safely.");
  }

  return {
    pageKey: canonicalUrl,
    siteKey: parsed.hostname,
    hostname: parsed.hostname,
    url: canonicalUrl,
    title: cleanString(rawTitle, MAX_TITLE_LENGTH) || parsed.hostname
  };
}

export function sanitizeTags(value) {
  const rawTags = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const tags = [];
  const seen = new Set();

  for (const rawTag of rawTags) {
    const tag = cleanString(rawTag, MAX_TAG_LENGTH).replace(/\s+/g, " ");
    const key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) {
      continue;
    }

    seen.add(key);
    tags.push(tag);
    if (tags.length === MAX_TAGS) {
      break;
    }
  }

  return tags;
}

export function sanitizeAnchor(value) {
  const exact = cleanString(value?.exact, MAX_HIGHLIGHT_LENGTH);
  if (!exact) {
    return null;
  }

  return {
    exact,
    prefix: cleanString(value?.prefix, MAX_CONTEXT_LENGTH, { trim: false }),
    suffix: cleanString(value?.suffix, MAX_CONTEXT_LENGTH, { trim: false }),
    occurrence:
      Number.isInteger(value?.occurrence) && value.occurrence >= 0
        ? value.occurrence
        : 0,
    occurrenceCount:
      Number.isInteger(value?.occurrenceCount) && value.occurrenceCount > 0
        ? value.occurrenceCount
        : 1
  };
}

function createPendingResolution() {
  return {
    status: "pending",
    reason: "",
    checkedAt: null,
    resolvedAt: null
  };
}

export function sanitizeEntry(value, index = 0, now = Date.now()) {
  const kind = value?.kind === "highlight" ? "highlight" : "note";
  const text = cleanString(
    value?.text,
    kind === "highlight" ? MAX_HIGHLIGHT_LENGTH : MAX_NOTE_LENGTH
  );
  if (!text) {
    return null;
  }

  let identity;
  try {
    identity = getPageIdentity(
      value?.url ?? value?.source?.url ?? value?.pageUrl,
      value?.title ?? value?.source?.title
    );
  } catch {
    return null;
  }

  const anchor = kind === "highlight" ? sanitizeAnchor(value?.anchor) : null;
  if (kind === "highlight" && !anchor) {
    return null;
  }

  const createdAt = cleanTimestamp(value?.createdAt, now);
  const updatedAt = Math.max(
    createdAt,
    cleanTimestamp(value?.updatedAt, createdAt)
  );
  const rawId = cleanString(value?.id, 128);

  return {
    id: rawId || createRecoveredId(kind, index, now),
    kind,
    scope: kind === "highlight" || value?.scope !== "site" ? "page" : "site",
    pageKey: identity.pageKey,
    siteKey: identity.siteKey,
    url: identity.url,
    title: identity.title,
    hostname: identity.hostname,
    text,
    tags: sanitizeTags(value?.tags),
    category: CATEGORY_IDS.has(value?.category) ? value.category : "general",
    color: COLOR_IDS.has(value?.color) ? value.color : "amber",
    pinned: value?.pinned === true,
    anchor,
    resolution: kind === "highlight" ? createPendingResolution() : null,
    createdAt,
    updatedAt
  };
}

function migrateLegacyState(value) {
  if (value?.version !== 1 || Array.isArray(value?.entries)) {
    return value;
  }

  const notes = Array.isArray(value?.notes)
    ? value.notes.map((note) => ({ ...note, kind: "note" }))
    : [];
  const highlights = Array.isArray(value?.highlights)
    ? value.highlights.map((highlight) => ({
        ...highlight,
        kind: "highlight",
        text: highlight.text ?? highlight.anchor?.exact
      }))
    : [];

  return {
    ...value,
    entries: [...notes, ...highlights]
  };
}

export function createDefaultState(now = Date.now()) {
  return {
    version: STATE_VERSION,
    entries: [],
    settings: {
      showMarker: true
    },
    createdAt: now,
    updatedAt: now
  };
}

export function sanitizeState(rawValue, now = Date.now()) {
  const value = migrateLegacyState(rawValue) ?? {};
  const state = createDefaultState(now);
  state.createdAt = cleanTimestamp(value.createdAt, now);
  state.updatedAt = Math.max(
    state.createdAt,
    cleanTimestamp(value.updatedAt, state.createdAt)
  );
  state.settings.showMarker = value?.settings?.showMarker !== false;

  const rawEntries = Array.isArray(value.entries) ? value.entries : [];
  const seenIds = new Set();

  for (const [index, rawEntry] of rawEntries.entries()) {
    if (state.entries.length === MAX_ENTRIES) {
      break;
    }

    const entry = sanitizeEntry(rawEntry, index, now);
    if (!entry || seenIds.has(entry.id)) {
      continue;
    }

    seenIds.add(entry.id);
    state.entries.push(entry);
  }

  return state;
}

export function estimateStateBytes(state) {
  return encoder.encode(JSON.stringify(state)).byteLength;
}

export function assertWithinStorageLimit(state) {
  const bytes = estimateStateBytes(state);
  if (bytes > MAX_STATE_BYTES) {
    throw new Error(
      `Page Notes is using ${formatBytes(bytes)}, above its ${formatBytes(
        MAX_STATE_BYTES
      )} safety limit. Export or remove older entries before saving more.`
    );
  }
  return bytes;
}

export function formatBytes(bytes) {
  const safeBytes = Math.max(0, Number(bytes) || 0);
  if (safeBytes < 1024) {
    return `${safeBytes} B`;
  }
  if (safeBytes < 1024 * 1024) {
    return `${(safeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(safeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getStoragePercent(bytes) {
  return Math.min(100, Math.round((Math.max(0, bytes) / MAX_STATE_BYTES) * 100));
}

export function upsertEntry(stateValue, rawEntry, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  const existingIndex = state.entries.findIndex(
    (entry) => entry.id === rawEntry?.id
  );
  const existing = existingIndex >= 0 ? state.entries[existingIndex] : null;
  const entry = sanitizeEntry(
    {
      ...rawEntry,
      id: rawEntry?.id || createId(rawEntry?.kind ?? "entry"),
      createdAt: existing?.createdAt ?? rawEntry?.createdAt ?? now,
      updatedAt: now
    },
    state.entries.length,
    now
  );

  if (!entry) {
    throw new Error("This entry is missing note text or a valid page address.");
  }

  if (existing && existing.kind !== entry.kind) {
    throw new Error("An entry cannot change between a note and a highlight.");
  }

  if (existingIndex >= 0) {
    state.entries.splice(existingIndex, 1, entry);
  } else {
    if (state.entries.length >= MAX_ENTRIES) {
      throw new Error(
        `Page Notes can hold up to ${MAX_ENTRIES} entries. Export or remove an older entry first.`
      );
    }
    state.entries.push(entry);
  }

  state.updatedAt = now;
  assertWithinStorageLimit(state);
  return { state, entry };
}

export function deleteEntry(stateValue, entryId, now = Date.now()) {
  const state = sanitizeState(stateValue, now);
  const nextEntries = state.entries.filter((entry) => entry.id !== entryId);
  if (nextEntries.length === state.entries.length) {
    throw new Error("That entry no longer exists.");
  }

  state.entries = nextEntries;
  state.updatedAt = now;
  return state;
}

export function createHighlightEntry(payload, now = Date.now()) {
  const anchor = sanitizeAnchor(payload?.anchor);
  if (!anchor) {
    throw new Error("Select a short piece of readable page text first.");
  }

  return sanitizeEntry(
    {
      id: createId("highlight"),
      kind: "highlight",
      scope: "page",
      url: payload?.url,
      title: payload?.title,
      text: anchor.exact,
      anchor,
      color: payload?.color ?? "amber",
      category: payload?.category ?? "reference",
      tags: payload?.tags,
      pinned: false,
      resolution: {
        status: "pending",
        reason: "",
        checkedAt: null,
        resolvedAt: null
      },
      createdAt: now,
      updatedAt: now
    },
    0,
    now
  );
}

export function getEntriesForPage(entries, identity) {
  return entries.filter(
    (entry) =>
      (entry.scope === "page" && entry.pageKey === identity.pageKey) ||
      (entry.scope === "site" &&
        entry.kind === "note" &&
        entry.siteKey === identity.siteKey)
  );
}

export function getPageApplicationPlan(
  entries,
  previousIdentity,
  rawUrl,
  rawTitle = ""
) {
  const identity = getPageIdentity(rawUrl, rawTitle);
  const previousPageKey =
    typeof previousIdentity === "string"
      ? previousIdentity
      : previousIdentity?.pageKey;
  const pageEntries = getEntriesForPage(entries, identity);

  return {
    identity,
    identityChanged:
      Boolean(previousPageKey) && previousPageKey !== identity.pageKey,
    pageEntries,
    highlights: pageEntries.filter(
      (entry) =>
        entry.kind === "highlight" && entry.pageKey === identity.pageKey
    )
  };
}

function sanitizeResolutionObservation(value) {
  if (
    typeof value?.id !== "string" ||
    !value.id.trim() ||
    !["resolved", "unresolved"].includes(value.status)
  ) {
    return null;
  }

  return {
    id: value.id.trim().slice(0, 128),
    status: value.status,
    reason:
      value.status === "unresolved"
        ? cleanString(value.reason || "not-found", 80)
        : ""
  };
}

export function sanitizeDocumentResolutionReport(value, now = Date.now()) {
  if (
    !Number.isInteger(value?.tabId) ||
    value.tabId < 0 ||
    !Number.isInteger(value?.frameId) ||
    value.frameId < 0
  ) {
    return null;
  }

  const documentToken = cleanString(value.documentToken, 128);
  let pageKey;
  try {
    pageKey = getPageIdentity(value.pageKey).pageKey;
  } catch {
    return null;
  }
  if (!documentToken) {
    return null;
  }

  const resolutions = [];
  const seenIds = new Set();
  const rawResolutions = Array.isArray(value.resolutions)
    ? value.resolutions.slice(0, MAX_ENTRIES)
    : [];
  for (const rawResolution of rawResolutions) {
    const resolution = sanitizeResolutionObservation(rawResolution);
    if (!resolution || seenIds.has(resolution.id)) {
      continue;
    }
    seenIds.add(resolution.id);
    resolutions.push(resolution);
  }

  return {
    tabId: value.tabId,
    frameId: value.frameId,
    documentToken,
    pageKey,
    checkedAt: cleanTimestamp(value.checkedAt, now),
    resolutions
  };
}

function shouldKeepResolutionReport(current, candidate) {
  if (current.checkedAt !== candidate.checkedAt) {
    return current.checkedAt > candidate.checkedAt;
  }
  if (!current.resolutions.length && candidate.resolutions.length) {
    return true;
  }
  return (
    current.resolutions.length > 0 &&
    candidate.resolutions.length > 0 &&
    current.documentToken !== candidate.documentToken
  );
}

export function replaceDocumentResolutionReport(
  reports,
  rawReport,
  now = Date.now()
) {
  const report = sanitizeDocumentResolutionReport(rawReport, now);
  if (!report) {
    throw new Error("The document resolution report is invalid.");
  }

  const currentReports = sanitizeDocumentResolutionReports(reports, now);
  const currentFrameReport = currentReports.find(
    (candidate) =>
      candidate.tabId === report.tabId && candidate.frameId === report.frameId
  );
  if (
    currentFrameReport &&
    shouldKeepResolutionReport(currentFrameReport, report)
  ) {
    return currentReports;
  }
  const tabNavigationCutoff = currentReports.find(
    (candidate) =>
      candidate.tabId === report.tabId &&
      candidate.frameId === TAB_NAVIGATION_FRAME_ID
  );
  if (
    report.frameId !== TAB_NAVIGATION_FRAME_ID &&
    tabNavigationCutoff &&
    report.checkedAt <= tabNavigationCutoff.checkedAt
  ) {
    return currentReports;
  }
  return sanitizeDocumentResolutionReports([
    ...currentReports
      .filter(
        (candidate) =>
          candidate.tabId !== report.tabId ||
          candidate.frameId !== report.frameId
      )
      .slice(-(MAX_DOCUMENT_RESOLUTION_REPORTS - 1)),
    report
  ], now);
}

export function createNavigationResolutionTombstones(
  reports,
  { tabId, pageKey, allFrames = false, checkedAt = Date.now() },
  now = Date.now()
) {
  const identity = getPageIdentity(pageKey);
  let nextReports = sanitizeDocumentResolutionReports(reports, now).map(
    (report) =>
      report.tabId === tabId && (allFrames || report.frameId === 0)
        ? {
            ...report,
            documentToken: `navigation-${tabId}-${report.frameId}-${checkedAt}`,
            checkedAt,
            resolutions: []
          }
        : report
  );

  nextReports = replaceDocumentResolutionReport(
    nextReports,
    {
      tabId,
      frameId: 0,
      documentToken: `navigation-${tabId}-0-${checkedAt}`,
      pageKey: identity.pageKey,
      checkedAt,
      resolutions: []
    },
    now
  );
  if (allFrames) {
    nextReports = replaceDocumentResolutionReport(
      nextReports,
      {
        tabId,
        frameId: TAB_NAVIGATION_FRAME_ID,
        documentToken: `tab-navigation-${tabId}-${checkedAt}`,
        pageKey: "https://page-notes.invalid/navigation",
        checkedAt,
        resolutions: []
      },
      now
    );
  }
  return nextReports;
}

export function sanitizeDocumentResolutionReports(values, now = Date.now()) {
  const cutoff = now - DOCUMENT_RESOLUTION_TTL_MS;
  const reports = [];
  const candidates = Array.isArray(values)
    ? values.slice(-MAX_DOCUMENT_RESOLUTION_REPORTS * 2)
    : [];

  for (const candidate of candidates) {
    const report = sanitizeDocumentResolutionReport(candidate, now);
    if (!report || report.checkedAt < cutoff) {
      continue;
    }
    const priorIndex = reports.findIndex(
      (prior) =>
        prior.tabId === report.tabId && prior.frameId === report.frameId
    );
    if (priorIndex >= 0) {
      if (shouldKeepResolutionReport(reports[priorIndex], report)) {
        continue;
      }
      reports.splice(priorIndex, 1);
    }
    reports.push(report);
  }

  const prioritizedReports = [
    ...reports.filter(
      (report) => report.frameId !== TAB_NAVIGATION_FRAME_ID
    ),
    ...reports.filter(
      (report) => report.frameId === TAB_NAVIGATION_FRAME_ID
    )
  ];
  const boundedReports = [];
  let byteLength = 2;
  for (let index = prioritizedReports.length - 1; index >= 0; index -= 1) {
    if (boundedReports.length >= MAX_DOCUMENT_RESOLUTION_REPORTS) {
      break;
    }
    const reportLength = TEXT_ENCODER.encode(
      JSON.stringify(prioritizedReports[index])
    ).byteLength;
    const separatorLength = boundedReports.length ? 1 : 0;
    if (
      byteLength + separatorLength + reportLength >
      MAX_DOCUMENT_RESOLUTION_BYTES
    ) {
      break;
    }
    byteLength += separatorLength + reportLength;
    boundedReports.unshift(prioritizedReports[index]);
  }

  return boundedReports;
}

export function summarizeDocumentResolutions(reports, now = Date.now()) {
  const observationsByEntry = new Map();

  for (const report of sanitizeDocumentResolutionReports(reports, now)) {
    for (const resolution of report.resolutions) {
      const observations = observationsByEntry.get(resolution.id) ?? [];
      observations.push({
        ...resolution,
        checkedAt: report.checkedAt,
        pageKey: report.pageKey
      });
      observationsByEntry.set(resolution.id, observations);
    }
  }

  const summary = {};
  for (const [entryId, observations] of observationsByEntry) {
    const statuses = new Set(
      observations.map((observation) => observation.status)
    );
    const reasons = new Set(
      observations
        .filter((observation) => observation.status === "unresolved")
        .map((observation) => observation.reason)
    );
    const consistent =
      statuses.size === 1 &&
      (statuses.has("resolved") || reasons.size === 1);
    const first = observations[0];

    summary[entryId] = {
      status: consistent ? first.status : "unresolved",
      reason:
        consistent && first.status === "unresolved"
          ? first.reason
          : consistent
            ? ""
            : "varies-by-document",
      checkedAt: Math.max(
        ...observations.map((observation) => observation.checkedAt)
      ),
      documentCount: observations.length
    };
  }

  return summary;
}

function createSearchText(entry) {
  return [
    entry.text,
    entry.title,
    entry.url,
    entry.hostname,
    entry.category,
    ...entry.tags
  ]
    .join("\n")
    .toLocaleLowerCase();
}

export function searchEntries(entries, query) {
  const terms = cleanString(query, 500)
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) {
    return [...entries];
  }

  return entries.filter((entry) => {
    const searchText = createSearchText(entry);
    return terms.every((term) => searchText.includes(term));
  });
}

export function filterAndSortEntries(entries, filters = {}) {
  const scope = ["all", "page", "site"].includes(filters.scope)
    ? filters.scope
    : "all";
  let matches = searchEntries(entries, filters.query ?? "");

  if (scope !== "all") {
    matches = matches.filter((entry) => entry.scope === scope);
  }
  if (filters.pinnedOnly) {
    matches = matches.filter((entry) => entry.pinned);
  }
  if (filters.unresolvedOnly) {
    matches = matches.filter(
      (entry) =>
        entry.kind === "highlight" &&
        entry.resolution?.status === "unresolved"
    );
  }

  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base"
  });
  const sort = filters.sort ?? "updated-desc";

  return matches.sort((left, right) => {
    if (sort === "created-asc") {
      return left.createdAt - right.createdAt;
    }
    if (sort === "created-desc") {
      return right.createdAt - left.createdAt;
    }
    if (sort === "title-asc") {
      return (
        collator.compare(left.title, right.title) ||
        right.updatedAt - left.updatedAt
      );
    }
    if (sort === "site-asc") {
      return (
        collator.compare(left.hostname, right.hostname) ||
        right.updatedAt - left.updatedAt
      );
    }
    return right.updatedAt - left.updatedAt;
  });
}

function findOccurrences(corpus, exact, maximum = 5_000) {
  const positions = [];
  let offset = 0;

  while (positions.length < maximum) {
    const position = corpus.indexOf(exact, offset);
    if (position < 0) {
      break;
    }
    positions.push(position);
    offset = position + 1;
  }

  return {
    positions,
    truncated:
      positions.length === maximum && corpus.indexOf(exact, offset) >= 0
  };
}

export function createTextQuoteAnchor(corpus, rawStart, rawEnd) {
  if (typeof corpus !== "string") {
    throw new Error("The page text could not be read.");
  }

  let start = Math.max(0, Math.floor(rawStart));
  let end = Math.min(corpus.length, Math.floor(rawEnd));
  if (end <= start) {
    throw new Error("Select some page text first.");
  }

  const rawExact = corpus.slice(start, end);
  const leadingWhitespace = rawExact.length - rawExact.trimStart().length;
  const trailingWhitespace = rawExact.length - rawExact.trimEnd().length;
  start += leadingWhitespace;
  end -= trailingWhitespace;

  const exact = corpus.slice(start, end);
  if (!exact) {
    throw new Error("Select some page text first.");
  }
  if (exact.length > MAX_HIGHLIGHT_LENGTH) {
    throw new Error(
      `Highlights can be up to ${MAX_HIGHLIGHT_LENGTH.toLocaleString()} characters.`
    );
  }

  const { positions, truncated } = findOccurrences(corpus, exact);
  if (truncated) {
    throw new Error(
      "That text occurs too many times on this page to anchor safely."
    );
  }
  const occurrence = positions.findIndex((position) => position === start);
  if (occurrence < 0) {
    throw new Error("The selected text could not be anchored on this page.");
  }

  return {
    exact,
    prefix: corpus.slice(Math.max(0, start - MAX_CONTEXT_LENGTH), start),
    suffix: corpus.slice(end, end + MAX_CONTEXT_LENGTH),
    occurrence,
    occurrenceCount: positions.length
  };
}

function inspectCandidate(corpus, anchor, start) {
  const end = start + anchor.exact.length;
  const prefixMatch =
    !anchor.prefix ||
    corpus.slice(Math.max(0, start - anchor.prefix.length), start) ===
      anchor.prefix;
  const suffixMatch =
    !anchor.suffix ||
    corpus.slice(end, end + anchor.suffix.length) === anchor.suffix;

  return {
    start,
    end,
    prefixMatch,
    suffixMatch,
    fullContextMatch: prefixMatch && suffixMatch,
    partialContextMatch:
      (Boolean(anchor.prefix) && prefixMatch) ||
      (Boolean(anchor.suffix) && suffixMatch)
  };
}

export function decideTextQuoteAnchor(corpus, rawAnchor) {
  const anchor = sanitizeAnchor(rawAnchor);
  if (!anchor || typeof corpus !== "string") {
    return { status: "unresolved", reason: "invalid-anchor" };
  }

  const { positions, truncated } = findOccurrences(corpus, anchor.exact);
  if (truncated) {
    return { status: "unresolved", reason: "too-many-matches" };
  }
  if (!positions.length) {
    return { status: "unresolved", reason: "text-not-found" };
  }

  const candidates = positions.map((position) =>
    inspectCandidate(corpus, anchor, position)
  );
  const fullMatches = candidates.filter(
    (candidate) => candidate.fullContextMatch
  );

  if (fullMatches.length === 1) {
    return {
      status: "resolved",
      start: fullMatches[0].start,
      end: fullMatches[0].end,
      confidence: "exact-context"
    };
  }
  if (fullMatches.length > 1) {
    return { status: "unresolved", reason: "ambiguous-context" };
  }

  if (candidates.length === 1) {
    const [candidate] = candidates;
    const hasStoredContext = Boolean(anchor.prefix || anchor.suffix);
    if (!hasStoredContext || candidate.partialContextMatch) {
      return {
        status: "resolved",
        start: candidate.start,
        end: candidate.end,
        confidence: "unique-text"
      };
    }
    return { status: "unresolved", reason: "context-changed" };
  }

  const partialMatches = candidates.filter(
    (candidate) => candidate.partialContextMatch
  );
  const expectedCandidate = candidates[anchor.occurrence];
  if (
    partialMatches.length === 1 &&
    positions.length === anchor.occurrenceCount &&
    partialMatches[0] === expectedCandidate
  ) {
    return {
      status: "resolved",
      start: expectedCandidate.start,
      end: expectedCandidate.end,
      confidence: "occurrence-context"
    };
  }

  return { status: "unresolved", reason: "ambiguous-text" };
}

export function mergeImportedState(
  currentValue,
  importedValue,
  now = Date.now()
) {
  const current = sanitizeState(currentValue, now);
  const importRoot =
    importedValue?.format === "page-notes-export" && importedValue?.state
      ? importedValue.state
      : importedValue;
  const recognized =
    importRoot &&
    typeof importRoot === "object" &&
    (Array.isArray(importRoot.entries) ||
      (importRoot.version === 1 &&
        (Array.isArray(importRoot.notes) ||
          Array.isArray(importRoot.highlights))));
  if (!recognized) {
    throw new Error("That JSON file is not a Page Notes export.");
  }
  const rawImportCount = Array.isArray(importRoot.entries)
    ? importRoot.entries.length
    : (Array.isArray(importRoot.notes) ? importRoot.notes.length : 0) +
      (Array.isArray(importRoot.highlights) ? importRoot.highlights.length : 0);
  if (rawImportCount > MAX_ENTRIES) {
    throw new Error(
      `That export contains ${rawImportCount} entries, above the ${MAX_ENTRIES}-entry safety limit.`
    );
  }
  const imported = sanitizeState(importRoot, now);
  const mergedById = new Map(
    current.entries.map((entry) => [entry.id, entry])
  );

  for (const entry of imported.entries) {
    const existing = mergedById.get(entry.id);
    if (!existing || entry.updatedAt >= existing.updatedAt) {
      mergedById.set(entry.id, entry);
    }
  }

  if (mergedById.size > MAX_ENTRIES) {
    throw new Error(
      `Importing these entries would exceed the ${MAX_ENTRIES}-entry safety limit. Remove or export older entries first.`
    );
  }
  const entries = [...mergedById.values()].sort(
    (left, right) => right.updatedAt - left.updatedAt
  );
  const merged = {
    ...current,
    entries,
    updatedAt: now
  };
  assertWithinStorageLimit(merged);

  return {
    state: merged,
    importedCount: imported.entries.length,
    totalCount: entries.length
  };
}
