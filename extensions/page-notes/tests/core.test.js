import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_ENTRIES,
  MAX_NOTE_LENGTH,
  MAX_STATE_BYTES,
  assertWithinStorageLimit,
  createDefaultState,
  createNavigationResolutionTombstones,
  createTextQuoteAnchor,
  decideTextQuoteAnchor,
  filterAndSortEntries,
  getEntriesForPage,
  getPageApplicationPlan,
  getPageIdentity,
  mergeImportedState,
  replaceDocumentResolutionReport,
  sanitizeDocumentResolutionReports,
  sanitizeState,
  summarizeDocumentResolutions,
  upsertEntry
} from "../lib/core.js";

function note(overrides = {}) {
  return {
    id: "note-1",
    kind: "note",
    scope: "page",
    url: "https://example.com/article?view=full#section",
    title: "Editorial systems",
    text: "Remember the useful paragraph.",
    tags: ["research", "reading"],
    category: "reference",
    color: "cobalt",
    pinned: false,
    createdAt: 100,
    updatedAt: 200,
    ...overrides
  };
}

function highlight(overrides = {}) {
  return {
    id: "highlight-1",
    kind: "highlight",
    scope: "page",
    url: "https://example.com/article?view=full",
    title: "Editorial systems",
    text: "useful paragraph",
    tags: [],
    category: "reference",
    color: "amber",
    pinned: false,
    anchor: {
      exact: "useful paragraph",
      prefix: "the ",
      suffix: " ends",
      occurrence: 0,
      occurrenceCount: 1
    },
    resolution: {
      status: "unresolved",
      reason: "text-not-found"
    },
    createdAt: 300,
    updatedAt: 400,
    ...overrides
  };
}

test("canonicalizes page identity conservatively", () => {
  const identity = getPageIdentity(
    "HTTPS://EXAMPLE.COM:443/a/path?mode=edit&item=2#comments",
    "  A title  "
  );

  assert.equal(
    identity.pageKey,
    "https://example.com/a/path?mode=edit&item=2"
  );
  assert.equal(identity.siteKey, "example.com");
  assert.equal(identity.title, "A title");
});

test("preserves functional query parameters and distinguishes query pages", () => {
  const first = getPageIdentity("https://example.com/search?q=notes&page=1");
  const second = getPageIdentity("https://example.com/search?q=notes&page=2");
  const reordered = getPageIdentity(
    "https://example.com/search?page=1&q=notes"
  );

  assert.notEqual(first.pageKey, second.pageKey);
  assert.notEqual(first.pageKey, reordered.pageKey);
});

test("uses the exact normalized hostname for site identity", () => {
  assert.equal(
    getPageIdentity("https://Docs.Example.com./a").siteKey,
    "docs.example.com"
  );
  assert.notEqual(
    getPageIdentity("https://docs.example.com/a").siteKey,
    getPageIdentity("https://example.com/a").siteKey
  );
});

test("migrates legacy notes and highlights into a sanitized v3 model", () => {
  const state = sanitizeState({
    version: 1,
    notes: [note({ id: "legacy-note" })],
    highlights: [highlight({ id: "legacy-highlight" })],
    settings: { showMarker: false },
    createdAt: 50
  });

  assert.equal(state.version, 3);
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries[0].kind, "note");
  assert.equal(state.entries[1].kind, "highlight");
  assert.equal(state.settings.showMarker, false);
});

test("migration removes persisted document-specific resolution outcomes", () => {
  const state = sanitizeState({
    version: 2,
    entries: [
      highlight({
        resolution: {
          status: "unresolved",
          reason: "text-not-found",
          checkedAt: 500
        }
      })
    ]
  });

  assert.deepEqual(state.entries[0].resolution, {
    status: "pending",
    reason: "",
    checkedAt: null,
    resolvedAt: null
  });
});

test("sanitization removes malformed entries and unsafe fields", () => {
  const state = sanitizeState({
    version: 2,
    entries: [
      note({
        tags: [" Research ", "research", "x".repeat(80)],
        category: "made-up",
        color: "chartreuse",
        text: "n".repeat(MAX_NOTE_LENGTH + 50)
      }),
      note({ id: "note-1", text: "duplicate id" }),
      note({ id: "bad-url", url: "chrome://settings" }),
      highlight({ id: "bad-anchor", anchor: null })
    ]
  });

  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].text.length, MAX_NOTE_LENGTH);
  assert.deepEqual(state.entries[0].tags, [
    "Research",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  ]);
  assert.equal(state.entries[0].category, "general");
  assert.equal(state.entries[0].color, "amber");
  assert.equal(state.entries[0].url.includes("#"), false);
});

test("sanitization replaces timestamps outside the supported date range", () => {
  const state = sanitizeState(
    {
      entries: [
        note({
          createdAt: 9_000_000_000_000_000,
          updatedAt: 9_000_000_000_000_000
        })
      ]
    },
    1_000
  );

  assert.equal(state.entries[0].createdAt, 1_000);
  assert.equal(state.entries[0].updatedAt, 1_000);
});

test("page lookups include exact-page entries and exact-host site notes", () => {
  const identity = getPageIdentity(
    "https://example.com/article?view=full#different-fragment"
  );
  const entries = sanitizeState({
    entries: [
      note(),
      note({
        id: "site-note",
        scope: "site",
        url: "https://example.com/another-page"
      }),
      note({
        id: "subdomain-note",
        scope: "site",
        url: "https://docs.example.com/"
      }),
      highlight()
    ]
  }).entries;

  assert.deepEqual(
    getEntriesForPage(entries, identity).map((entry) => entry.id),
    ["note-1", "site-note", "highlight-1"]
  );
});

test("SPA application plans switch identity before selecting highlights", () => {
  const firstIdentity = getPageIdentity("https://example.com/first");
  const entries = sanitizeState({
    entries: [
      highlight({ id: "first", url: "https://example.com/first" }),
      highlight({ id: "second", url: "https://example.com/second" })
    ]
  }).entries;

  const plan = getPageApplicationPlan(
    entries,
    firstIdentity,
    "https://example.com/second#section",
    "Second"
  );

  assert.equal(plan.identityChanged, true);
  assert.equal(plan.identity.pageKey, "https://example.com/second");
  assert.deepEqual(
    plan.highlights.map((entry) => entry.id),
    ["second"]
  );
});

test("same-page application plans retain identity across fragment changes", () => {
  const identity = getPageIdentity(
    "https://example.com/article?view=full#one"
  );
  const plan = getPageApplicationPlan(
    sanitizeState({ entries: [highlight()] }).entries,
    identity,
    "https://example.com/article?view=full#two",
    "Article"
  );

  assert.equal(plan.identityChanged, false);
  assert.deepEqual(
    plan.highlights.map((entry) => entry.id),
    ["highlight-1"]
  );
});

test("upsert preserves stable creation time and enforces entry limits", () => {
  const initial = sanitizeState({ entries: [note()] }, 1_000);
  const updated = upsertEntry(
    initial,
    note({ id: "note-1", text: "Updated" }),
    2_000
  );

  assert.equal(updated.entry.createdAt, 100);
  assert.equal(updated.entry.updatedAt, 2_000);
  assert.equal(updated.entry.text, "Updated");

  const full = createDefaultState(1);
  full.entries = Array.from({ length: MAX_ENTRIES }, (_, index) =>
    note({
      id: `note-${index}`,
      text: `Note ${index}`,
      createdAt: index + 1,
      updatedAt: index + 1
    })
  );
  assert.throws(
    () => upsertEntry(full, note({ id: "one-too-many" }), 5_000),
    /up to 300 entries/
  );
});

test("rejects a serialized state above the byte safety limit", () => {
  const oversized = createDefaultState();
  oversized.entries = [
    {
      ...note(),
      text: "x".repeat(MAX_STATE_BYTES)
    }
  ];
  assert.throws(() => assertWithinStorageLimit(oversized), /safety limit/);
});

test("creates a bounded quote anchor with occurrence metadata", () => {
  const corpus = "Before alpha target omega. Again: target done.";
  const start = corpus.indexOf("target");
  const anchor = createTextQuoteAnchor(corpus, start, start + 6);

  assert.equal(anchor.exact, "target");
  assert.equal(anchor.occurrence, 0);
  assert.equal(anchor.occurrenceCount, 2);
  assert.equal(anchor.prefix.endsWith("alpha "), true);
  assert.equal(anchor.suffix.startsWith(" omega"), true);
});

test("resolves a unique exact-context match", () => {
  const corpus = "Intro. alpha target omega. End.";
  const anchor = createTextQuoteAnchor(
    corpus,
    corpus.indexOf("target"),
    corpus.indexOf("target") + 6
  );

  assert.deepEqual(decideTextQuoteAnchor(corpus, anchor), {
    status: "resolved",
    start: corpus.indexOf("target"),
    end: corpus.indexOf("target") + 6,
    confidence: "exact-context"
  });
});

test("does not resolve when unique text has incompatible context", () => {
  const original = "alpha target omega";
  const anchor = createTextQuoteAnchor(
    original,
    original.indexOf("target"),
    original.indexOf("target") + 6
  );

  assert.deepEqual(decideTextQuoteAnchor("changed target elsewhere", anchor), {
    status: "unresolved",
    reason: "context-changed"
  });
});

test("does not choose between ambiguous repeated matches", () => {
  const corpus = "same target same / same target same";
  const anchor = {
    exact: "target",
    prefix: "same ",
    suffix: " same",
    occurrence: 0,
    occurrenceCount: 2
  };

  assert.deepEqual(decideTextQuoteAnchor(corpus, anchor), {
    status: "unresolved",
    reason: "ambiguous-context"
  });
});

test("uses unchanged occurrence metadata only with contextual evidence", () => {
  const original = "first target A; second target B";
  const second = original.lastIndexOf("target");
  const anchor = createTextQuoteAnchor(original, second, second + 6);
  const changed = "other target A; second target B";
  const decision = decideTextQuoteAnchor(changed, {
    ...anchor,
    prefix: "second "
  });

  assert.equal(decision.status, "resolved");
  assert.equal(decision.start, changed.lastIndexOf("target"));

  assert.deepEqual(
    decideTextQuoteAnchor("target / target", {
      ...anchor,
      prefix: "missing ",
      suffix: ""
    }),
    { status: "unresolved", reason: "ambiguous-text" }
  );
});

test("counts overlapping occurrences and refuses a newly ambiguous match", () => {
  const corpus = "banana";
  const anchor = createTextQuoteAnchor(corpus, 3, 6);
  assert.equal(anchor.occurrence, 1);
  assert.equal(anchor.occurrenceCount, 2);

  const original = "LaaaR";
  const originalAnchor = createTextQuoteAnchor(original, 1, 4);
  assert.deepEqual(decideTextQuoteAnchor("LaaaaR", originalAnchor), {
    status: "unresolved",
    reason: "ambiguous-text"
  });
});

test("searches text, title, URL, hostname, and tags then filters and sorts", () => {
  const entries = sanitizeState({
    entries: [
      note({
        id: "alpha",
        text: "A concise observation",
        title: "Design notes",
        tags: ["systems"],
        pinned: true,
        updatedAt: 500
      }),
      note({
        id: "beta",
        scope: "site",
        url: "https://journal.example.net/path",
        title: "Field log",
        text: "Another thought",
        tags: ["writing"],
        updatedAt: 600
      }),
      highlight({ id: "gamma", updatedAt: 700 })
    ]
  }).entries;

  assert.deepEqual(
    filterAndSortEntries(entries, { query: "design systems" }).map(
      (entry) => entry.id
    ),
    ["alpha"]
  );
  assert.deepEqual(
    filterAndSortEntries(entries, {
      query: "journal.example.net writing",
      scope: "site"
    }).map((entry) => entry.id),
    ["beta"]
  );
  assert.deepEqual(
    filterAndSortEntries(entries, { pinnedOnly: true }).map(
      (entry) => entry.id
    ),
    ["alpha"]
  );
  const ephemeralEntries = entries.map((entry) =>
    entry.id === "gamma"
      ? {
          ...entry,
          resolution: {
            status: "unresolved",
            reason: "text-not-found"
          }
        }
      : entry
  );
  assert.deepEqual(
    filterAndSortEntries(ephemeralEntries, { unresolvedOnly: true }).map(
      (entry) => entry.id
    ),
    ["gamma"]
  );
});

test("document resolution reports replace per frame without touching state", () => {
  const state = sanitizeState({ entries: [highlight()] }, 1_000);
  const before = JSON.stringify(state);
  let reports = replaceDocumentResolutionReport(
    [],
    {
      tabId: 7,
      frameId: 0,
      documentToken: "document-one",
      pageKey: "https://example.com/article?view=full",
      checkedAt: 2_000,
      resolutions: [
        {
          id: "highlight-1",
          status: "resolved",
          reason: ""
        }
      ]
    },
    2_000
  );
  reports = replaceDocumentResolutionReport(
    reports,
    {
      tabId: 7,
      frameId: 0,
      documentToken: "document-two",
      pageKey: "https://example.com/article?view=full",
      checkedAt: 2_100,
      resolutions: [
        {
          id: "highlight-1",
          status: "unresolved",
          reason: "text-not-found"
        }
      ]
    },
    2_100
  );
  reports = replaceDocumentResolutionReport(
    reports,
    {
      tabId: 7,
      frameId: 0,
      documentToken: "late-old-document",
      pageKey: "https://example.com/old-page",
      checkedAt: 2_050,
      resolutions: [
        {
          id: "highlight-1",
          status: "resolved",
          reason: ""
        }
      ]
    },
    2_200
  );

  assert.equal(reports.length, 1);
  assert.equal(reports[0].documentToken, "document-two");
  assert.equal(JSON.stringify(state), before);
  assert.equal(state.entries[0].resolution.status, "pending");
});

test("empty document tombstones reject late resolution reports", () => {
  let reports = replaceDocumentResolutionReport(
    [],
    {
      tabId: 9,
      frameId: 0,
      documentToken: "old-document",
      pageKey: "https://example.com/old",
      checkedAt: 3_000,
      resolutions: [
        { id: "highlight-1", status: "resolved", reason: "" }
      ]
    },
    3_000
  );
  reports = replaceDocumentResolutionReport(
    reports,
    {
      tabId: 9,
      frameId: 0,
      documentToken: "new-empty-document",
      pageKey: "https://example.com/new",
      checkedAt: 4_000,
      resolutions: []
    },
    4_000
  );
  reports = replaceDocumentResolutionReport(
    reports,
    {
      tabId: 9,
      frameId: 0,
      documentToken: "late-old-document",
      pageKey: "https://example.com/old",
      checkedAt: 4_000,
      resolutions: [
        { id: "highlight-1", status: "unresolved", reason: "text-not-found" }
      ]
    },
    4_100
  );

  assert.equal(reports.length, 1);
  assert.equal(reports[0].documentToken, "new-empty-document");
  assert.deepEqual(summarizeDocumentResolutions(reports, 4_100), {});
});

test("same-document navigation preserves child-frame observations", () => {
  const reports = createNavigationResolutionTombstones(
    [
      {
        tabId: 12,
        frameId: 0,
        documentToken: "top-document",
        pageKey: "https://example.com/one",
        checkedAt: 5_000,
        resolutions: [
          { id: "top-highlight", status: "resolved", reason: "" }
        ]
      },
      {
        tabId: 12,
        frameId: 4,
        documentToken: "child-document",
        pageKey: "https://frame.example.com/article",
        checkedAt: 5_000,
        resolutions: [
          { id: "frame-highlight", status: "resolved", reason: "" }
        ]
      }
    ],
    {
      tabId: 12,
      pageKey: "https://example.com/two",
      checkedAt: 6_000
    },
    6_000
  );

  assert.equal(reports.find((report) => report.frameId === 0).resolutions.length, 0);
  assert.equal(
    reports.find((report) => report.frameId === 4).resolutions[0].id,
    "frame-highlight"
  );
});

test("full navigation tombstones every observed frame", () => {
  const reports = createNavigationResolutionTombstones(
    [
      {
        tabId: 12,
        frameId: 0,
        documentToken: "top-document",
        pageKey: "https://example.com/one",
        checkedAt: 5_000,
        resolutions: [
          { id: "top-highlight", status: "resolved", reason: "" }
        ]
      },
      {
        tabId: 12,
        frameId: 4,
        documentToken: "child-document",
        pageKey: "https://frame.example.com/article",
        checkedAt: 5_000,
        resolutions: [
          { id: "frame-highlight", status: "resolved", reason: "" }
        ]
      }
    ],
    {
      tabId: 12,
      pageKey: "https://example.com/two",
      allFrames: true,
      checkedAt: 6_000
    },
    6_000
  );

  assert.equal(reports.every((report) => report.resolutions.length === 0), true);
});

test("full navigation rejects delayed reports from unobserved child frames", () => {
  let reports = createNavigationResolutionTombstones(
    [],
    {
      tabId: 15,
      pageKey: "https://example.com/new",
      allFrames: true,
      checkedAt: 6_000
    },
    6_000
  );
  reports = replaceDocumentResolutionReport(
    reports,
    {
      tabId: 15,
      frameId: 4,
      documentToken: "late-child-document",
      pageKey: "https://frame.example.com/old",
      checkedAt: 5_000,
      resolutions: [
        { id: "frame-highlight", status: "resolved", reason: "" }
      ]
    },
    6_100
  );

  assert.deepEqual(summarizeDocumentResolutions(reports, 6_100), {});
});

test("session resolution reports survive serialization and are sanitized", () => {
  const reports = sanitizeDocumentResolutionReports(
    JSON.parse(
      JSON.stringify([
        {
          tabId: 7,
          frameId: 0,
          documentToken: "expired",
          pageKey: "https://example.com/old",
          checkedAt: 1,
          resolutions: [
            { id: "highlight-1", status: "resolved", reason: "" }
          ]
        },
        {
          tabId: 7,
          frameId: 0,
          documentToken: "current",
          pageKey: "https://example.com/article",
          checkedAt: 1_999_000,
          resolutions: [
            {
              id: "highlight-1",
              status: "unresolved",
              reason: "text-not-found"
            }
          ]
        },
        { tabId: "invalid", resolutions: [] }
      ])
    ),
    2_000_000
  );

  assert.equal(reports.length, 1);
  assert.equal(reports[0].documentToken, "current");
  assert.equal(
    summarizeDocumentResolutions(reports, 2_000_000)["highlight-1"].status,
    "unresolved"
  );
});

test("session resolution reports stay bounded", () => {
  const reports = sanitizeDocumentResolutionReports(
    Array.from({ length: 575 }, (_, tabId) => ({
      tabId,
      frameId: 0,
      documentToken: `document-${tabId}`,
      pageKey: `https://example.com/article/${tabId}`,
      checkedAt: 10_000 + tabId,
      resolutions: [
        { id: "highlight-1", status: "resolved", reason: "" }
      ]
    })),
    20_000
  );

  assert.equal(reports.length, 500);
  assert.equal(reports[0].tabId, 75);
  assert.equal(reports.at(-1).tabId, 574);
});

test("session resolution reports respect the Chrome 105 byte quota", () => {
  const reports = sanitizeDocumentResolutionReports(
    Array.from({ length: 100 }, (_, tabId) => ({
      tabId,
      frameId: 0,
      documentToken: `document-${tabId}`,
      pageKey: `https://example.com/article/${tabId}`,
      checkedAt: 10_000 + tabId,
      resolutions: Array.from({ length: MAX_ENTRIES }, (_, index) => ({
        id: `${tabId}-${index}-${"x".repeat(110)}`,
        status: "unresolved",
        reason: "y".repeat(80)
      }))
    })),
    20_000
  );

  assert.ok(reports.length < 100);
  assert.ok(
    new TextEncoder().encode(JSON.stringify(reports)).byteLength <= 700_000
  );
  assert.equal(reports.at(-1).tabId, 99);
});

test("opposing documents aggregate deterministically without a write loop", () => {
  const reports = [
    {
      tabId: 1,
      frameId: 0,
      documentToken: "resolved-document",
      pageKey: "https://example.com/article?view=full",
      checkedAt: 3_000,
      resolutions: [{ id: "highlight-1", status: "resolved", reason: "" }]
    },
    {
      tabId: 2,
      frameId: 0,
      documentToken: "unresolved-document",
      pageKey: "https://example.com/article?view=full",
      checkedAt: 3_100,
      resolutions: [
        {
          id: "highlight-1",
          status: "unresolved",
          reason: "text-not-found"
        }
      ]
    }
  ];

  const forward = summarizeDocumentResolutions(reports, 3_200);
  const reverse = summarizeDocumentResolutions([...reports].reverse(), 3_200);
  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward["highlight-1"], {
    status: "unresolved",
    reason: "varies-by-document",
    checkedAt: 3_100,
    documentCount: 2
  });
});

test("merges imports by stable ID and keeps the newest version", () => {
  const current = sanitizeState({
    entries: [note({ text: "Old", updatedAt: 200 })]
  });
  const imported = {
    format: "page-notes-export",
    state: {
      version: 2,
      entries: [
        note({ text: "Imported", updatedAt: 900 }),
        note({ id: "new-note", text: "New", updatedAt: 800 })
      ]
    }
  };

  const result = mergeImportedState(current, imported, 1_000);
  assert.equal(result.importedCount, 2);
  assert.equal(result.totalCount, 2);
  assert.equal(
    result.state.entries.find((entry) => entry.id === "note-1").text,
    "Imported"
  );
});

test("rejects unrelated JSON instead of silently importing nothing", () => {
  assert.throws(
    () => mergeImportedState(createDefaultState(), { bookmarks: [] }),
    /not a Page Notes export/
  );
});

test("rejects imports that would discard entries at the capacity limit", () => {
  const existing = sanitizeState({
    entries: Array.from({ length: 200 }, (_, index) =>
      note({
        id: `existing-${index}`,
        text: `Existing ${index}`,
        updatedAt: index + 1
      })
    )
  });
  const imported = {
    version: 2,
    entries: Array.from({ length: 101 }, (_, index) =>
      note({
        id: `imported-${index}`,
        text: `Imported ${index}`,
        updatedAt: index + 500
      })
    )
  };

  assert.throws(
    () => mergeImportedState(existing, imported),
    /would exceed the 300-entry safety limit/
  );
});

test("rejects an export that is itself above the entry limit", () => {
  const imported = {
    version: 2,
    entries: Array.from({ length: MAX_ENTRIES + 1 }, (_, index) =>
      note({
        id: `imported-${index}`,
        text: `Imported ${index}`
      })
    )
  };

  assert.throws(
    () => mergeImportedState(createDefaultState(), imported),
    /above the 300-entry safety limit/
  );
});
