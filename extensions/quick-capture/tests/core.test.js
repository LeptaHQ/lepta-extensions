import assert from "node:assert/strict";
import test from "node:test";

import {
  CONTEXT_DEDUPE_WINDOW_MS,
  DAY_MS,
  MAX_ITEMS,
  StorageBudgetError,
  appendContextReceipt,
  applyAutoArchive,
  assertStateCanGrow,
  buildContextFingerprint,
  canonicalizeUrl,
  createCapture,
  createDefaultState,
  createExportData,
  filterItems,
  formatBadgeText,
  getBadgeCount,
  getRetentionSummary,
  getSafeUrl,
  getStorageHealth,
  isDuplicateContextEvent,
  matchesSearch,
  mergeImportedData,
  normalizeTags,
  parseImportData,
  queryItems,
  sanitizeState,
  sortItems,
  updateCapture
} from "../lib/core.js";

function makeCapture(overrides = {}) {
  return createCapture(
    {
      type: "note",
      text: "Write the launch brief",
      tags: ["Work"],
      ...overrides
    },
    overrides.now ?? 1_000,
    overrides.id ?? "capture-one"
  );
}

test("creates the complete item model and normalizes tags", () => {
  const item = makeCapture({
    type: "selection",
    text: "  A useful quote  ",
    title: "Article",
    url: "HTTPS://Example.COM:443/read?q=1#part",
    tags: [" #Research ", "research", "Deep   Work", "", "Ideas"],
    selectionContext: {
      pageTitle: "Article",
      pageUrl: "https://example.com/read?q=1#part",
      before: "Before ",
      after: " after"
    }
  });

  assert.deepEqual(item.tags, ["research", "deep work", "ideas"]);
  assert.equal(item.url, "https://example.com/read?q=1#part");
  assert.equal(item.selectionContext.before, "Before");
  assert.equal(item.id, "capture-one");
  assert.equal(item.createdAt, 1_000);
  assert.equal(item.updatedAt, 1_000);
  assert.equal(item.pinned, false);
  assert.equal(item.archived, false);
});

test("parses comma tags and enforces normalized uniqueness", () => {
  assert.deepEqual(
    normalizeTags(" Work, #work, Reading List, READING   LIST, personal "),
    ["work", "reading list", "personal"]
  );
});

test("allows only conservative HTTP(S) source URLs", () => {
  assert.equal(
    canonicalizeUrl("https://Example.com:443/a?utm_source=kept#section"),
    "https://example.com/a?utm_source=kept#section"
  );
  assert.equal(getSafeUrl("chrome://settings"), "");
  assert.throws(() => canonicalizeUrl("javascript:alert(1)"), /Only http/);
  assert.throws(
    () => canonicalizeUrl("https://user:secret@example.com/private"),
    /credentials/
  );
  assert.throws(
    () => canonicalizeUrl(`https://example.com/${"x".repeat(4_096)}`),
    /characters or fewer/
  );
});

test("requires content and required URLs by capture type", () => {
  assert.throws(() => createCapture({ type: "note", text: "" }), /Write something/);
  assert.throws(
    () => createCapture({ type: "selection", text: "" }),
    /Select some text/
  );
  assert.throws(
    () => createCapture({ type: "page", text: "Settings", url: "chrome://settings" }),
    /Only http/
  );
  assert.equal(
    createCapture({ type: "link", text: "", url: "https://example.com" }).text,
    "https://example.com/"
  );
});

test("updates content while preserving stable identity and creation time", () => {
  const item = makeCapture();
  const updated = updateCapture(
    item,
    { text: "Revised brief", tags: "launch, work", pinned: true },
    2_000
  );

  assert.equal(updated.id, item.id);
  assert.equal(updated.createdAt, item.createdAt);
  assert.equal(updated.updatedAt, 2_000);
  assert.equal(updated.pinned, true);
  assert.deepEqual(updated.tags, ["launch", "work"]);
});

test("sanitizes state, settings, malformed items, and duplicate IDs", () => {
  const state = sanitizeState(
    {
      version: 999,
      items: [
        makeCapture({ id: "same" }),
        makeCapture({ id: "same", text: "Duplicate ID" }),
        { id: "bad", type: "link", text: "Unsafe", url: "file:///tmp/a" },
        makeCapture({ id: "second", type: "page", url: "https://example.com" })
      ],
      settings: {
        postCapture: "unknown",
        badgeMode: "none",
        defaultTags: "#One, one, Two",
        autoArchiveDays: -4,
        theme: "light"
      },
      pendingError: {
        message: "Could not save",
        source: "context",
        createdAt: 900
      }
    },
    1_000
  );

  assert.equal(state.version, 1);
  assert.deepEqual(
    state.items.map((item) => item.id),
    ["same", "second"]
  );
  assert.equal(state.settings.postCapture, "stay");
  assert.equal(state.settings.badgeMode, "none");
  assert.deepEqual(state.settings.defaultTags, ["one", "two"]);
  assert.equal(state.settings.autoArchiveDays, 0);
  assert.equal(state.pendingError.message, "Could not save");
});

test("replaces imported timestamps outside the JavaScript Date range", () => {
  const state = sanitizeState(
    {
      items: [
        {
          ...makeCapture(),
          createdAt: 1e308,
          updatedAt: 1e308
        }
      ]
    },
    5_000
  );

  assert.equal(state.items[0].createdAt, 5_000);
  assert.equal(state.items[0].updatedAt, 5_000);
});

test("searches text, title, URL, and tags using all query terms", () => {
  const item = makeCapture({
    text: "Read the product strategy",
    title: "Quarterly planning",
    url: "https://example.com/strategy",
    tags: ["leadership", "q3"]
  });

  assert.equal(matchesSearch(item, "product q3"), true);
  assert.equal(matchesSearch(item, "planning example.com"), true);
  assert.equal(matchesSearch(item, "product finance"), false);
});

test("filters by type and status, then sorts pinned items first", () => {
  const items = [
    makeCapture({ id: "old", now: 100, text: "Old" }),
    makeCapture({ id: "new", now: 300, text: "New", archived: true }),
    makeCapture({
      id: "pin",
      now: 200,
      text: "Pinned",
      type: "page",
      url: "https://example.com",
      pinned: true
    })
  ];

  assert.deepEqual(
    filterItems(items, { status: "inbox" }).map((item) => item.id),
    ["old", "pin"]
  );
  assert.deepEqual(
    filterItems(items, { status: "archived" }).map((item) => item.id),
    ["new"]
  );
  assert.deepEqual(
    filterItems(items, { type: "page", status: "all" }).map((item) => item.id),
    ["pin"]
  );
  assert.deepEqual(
    sortItems(items, "newest").map((item) => item.id),
    ["pin", "new", "old"]
  );
  assert.deepEqual(
    queryItems(items, { status: "all", query: "old", sort: "title" }).map(
      (item) => item.id
    ),
    ["old"]
  );
});

test("deduplicates only an identical context event inside the bounded window", async () => {
  const first = {
    type: "selection",
    text: "Same words",
    title: "Page",
    url: "https://example.com/a",
    selectionContext: {
      pageTitle: "Page",
      pageUrl: "https://example.com/a",
      before: "before",
      after: "after"
    }
  };
  const sameFingerprint = await buildContextFingerprint(first);
  const differentSourceFingerprint = await buildContextFingerprint({
    ...first,
    url: "https://example.com/b",
    selectionContext: {
      ...first.selectionContext,
      pageUrl: "https://example.com/b"
    }
  });
  const receipts = appendContextReceipt([], {
    fingerprint: sameFingerprint,
    capturedAt: 10_000,
    itemId: "one"
  });

  assert.equal(
    isDuplicateContextEvent(receipts, sameFingerprint, 10_100),
    true
  );
  assert.equal(
    isDuplicateContextEvent(receipts, differentSourceFingerprint, 10_100),
    false
  );
  assert.equal(
    isDuplicateContextEvent(
      receipts,
      sameFingerprint,
      10_000 + CONTEXT_DEDUPE_WINDOW_MS + 1
    ),
    false
  );
});

test("exports and imports a versioned sanitized backup", () => {
  const state = createDefaultState();
  state.items.push(makeCapture());
  state.settings.theme = "light";
  const exported = createExportData(state, Date.UTC(2026, 0, 1));
  const imported = parseImportData(JSON.stringify(exported), Date.UTC(2026, 0, 2));

  assert.equal(exported.format, "quick-capture");
  assert.equal(exported.version, 1);
  assert.equal(imported.items.length, 1);
  assert.equal(imported.settings.theme, "light");
  assert.equal(imported.rejectedCount, 0);
  assert.throws(() => parseImportData("{}"), /not a supported/);
  assert.throws(() => parseImportData("{bad json"), /not valid JSON/);
});

test("merge import preserves existing IDs and resolves collisions", () => {
  const current = createDefaultState();
  current.items.push(makeCapture({ id: "same" }));
  const imported = {
    items: [makeCapture({ id: "same", text: "Imported" })],
    settings: current.settings,
    rejectedCount: 0
  };
  const result = mergeImportedData(current, imported, {
    mode: "merge",
    idFactory: () => "replacement"
  });

  assert.equal(result.addedCount, 1);
  assert.deepEqual(
    current.items.map((item) => item.id),
    ["replacement", "same"]
  );
});

test("merge import rejects item-cap overflow without truncating existing data", () => {
  const current = createDefaultState();
  current.items = Array.from({ length: MAX_ITEMS }, (_, index) => ({
    id: `existing-${index}`
  }));
  const imported = {
    items: [makeCapture({ id: "new" })],
    settings: current.settings,
    rejectedCount: 0
  };

  assert.throws(
    () => mergeImportedData(current, imported, { mode: "merge" }),
    /capture limit/
  );
  assert.equal(current.items.length, MAX_ITEMS);
  assert.equal(current.items.at(-1).id, `existing-${MAX_ITEMS - 1}`);
});

test("auto-archive skips pinned items and reports retention", () => {
  const state = createDefaultState();
  state.settings.autoArchiveDays = 30;
  state.items = [
    makeCapture({ id: "old", now: 1_000 }),
    makeCapture({ id: "pinned", now: 1_000, pinned: true }),
    makeCapture({ id: "recent", now: 45 * DAY_MS })
  ];
  const now = 50 * DAY_MS;

  assert.equal(applyAutoArchive(state, now), 1);
  assert.equal(state.items[0].archived, true);
  assert.equal(state.items[1].archived, false);
  const summary = getRetentionSummary(state, now);
  assert.equal(summary.total, 3);
  assert.equal(summary.active, 2);
  assert.equal(summary.archived, 1);
  assert.equal(summary.pinned, 1);
  assert.equal(summary.nextAutoArchiveAt, 75 * DAY_MS);
});

test("badge modes and compact text count the intended records", () => {
  const state = createDefaultState();
  state.items = [
    makeCapture({ id: "active" }),
    makeCapture({ id: "archived", archived: true })
  ];

  assert.equal(getBadgeCount(state, "inbox"), 2);
  assert.equal(getBadgeCount(state, "unarchived"), 1);
  assert.equal(getBadgeCount(state, "none"), null);
  assert.equal(formatBadgeText(0), "");
  assert.equal(formatBadgeText(1_205), "999+");
});

test("reports storage thresholds and blocks only state growth near budget", () => {
  assert.equal(getStorageHealth(74, 100).level, "healthy");
  assert.equal(getStorageHealth(75, 100).level, "warning");
  assert.equal(getStorageHealth(85, 100).level, "critical");
  assert.equal(getStorageHealth(92, 100).level, "blocked");

  const state = createDefaultState();
  state.items.push(makeCapture({ text: "x".repeat(3_000) }));
  assert.throws(
    () => assertStateCanGrow(state, 0, 1_000),
    StorageBudgetError
  );
  assert.doesNotThrow(() =>
    assertStateCanGrow(state, Number.MAX_SAFE_INTEGER, 1_000)
  );
});
