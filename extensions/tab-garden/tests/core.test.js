import assert from "node:assert/strict";
import test from "node:test";

import {
  DAY_MS,
  MAX_SESSIONS,
  MAX_SNOOZES,
  MAX_STATE_BYTES,
  MAX_TABS_PER_SESSION,
  MAX_TOTAL_SESSION_TABS,
  addSession,
  addSnooze,
  calculateSnoozeTime,
  countDuplicateTabs,
  createDefaultState,
  createSession,
  createSnooze,
  dedupeTabsForRestore,
  getDomainGroup,
  getEffectiveTabUrl,
  getNextSnoozeDueAt,
  getStateByteSize,
  getUnsupportedUrlReason,
  isRestorableUrl,
  normalizeComparableUrl,
  normalizeDomain,
  sanitizeState,
  toStoredTab
} from "../lib/core.js";

test("accepts only safely restorable web and file URLs", () => {
  assert.equal(isRestorableUrl("https://example.com/path"), true);
  assert.equal(isRestorableUrl("http://example.com"), true);
  assert.equal(isRestorableUrl("file:///Users/me/notes.txt"), true);
  assert.equal(isRestorableUrl("chrome://settings"), false);
  assert.equal(isRestorableUrl("chrome-extension://abc/options.html"), false);
  assert.equal(isRestorableUrl("https://example..com/path"), false);
  assert.match(getUnsupportedUrlReason("chrome://settings"), /internal pages/);
});

test("prefers a pending navigation over the previously committed URL", () => {
  assert.equal(
    getEffectiveTabUrl({
      url: "https://old.example/",
      pendingUrl: "https://new.example/"
    }),
    "https://new.example/"
  );
  assert.equal(
    countDuplicateTabs([
      { url: "https://old.example/", pendingUrl: "https://new.example/" },
      { url: "https://new.example/" }
    ]),
    1
  );
  assert.equal(
    toStoredTab({
      title: "Loading",
      url: "https://old.example/",
      pendingUrl: "https://new.example/"
    }).url,
    "https://new.example/"
  );
});

test("normalizes domains and creates stable grouping labels", () => {
  assert.equal(normalizeDomain("HTTPS://WWW.Example.COM/path"), "example.com");
  assert.deepEqual(getDomainGroup("https://www.example.com/a"), {
    key: "example.com",
    label: "example.com"
  });
  assert.deepEqual(getDomainGroup("file:///tmp/notes.txt"), {
    key: "local-files",
    label: "Local files"
  });
  assert.equal(getDomainGroup("chrome://history"), null);
});

test("normalizes comparable URLs without discarding meaningful parts", () => {
  assert.equal(
    normalizeComparableUrl("HTTPS://EXAMPLE.COM:443/path?q=1#two"),
    "https://example.com/path?q=1#two"
  );
  assert.notEqual(
    normalizeComparableUrl("https://example.com/path?q=1"),
    normalizeComparableUrl("https://example.com/path?q=2")
  );
});

test("counts duplicate tabs beyond the first occurrence", () => {
  const tabs = [
    { url: "https://example.com/" },
    { url: "https://EXAMPLE.com:443/" },
    { url: "https://other.example/" },
    { url: "https://example.com/" },
    { url: "chrome://settings" }
  ];
  assert.equal(countDuplicateTabs(tabs), 2);
});

test("creates named sessions with the minimum restorable tab data", () => {
  const session = createSession({
    name: "  Research bed  ",
    tabs: [
      {
        title: "Example",
        url: "https://example.com/article",
        pinned: true,
        groupLabel: "Reading"
      },
      { title: "Settings", url: "chrome://settings" }
    ],
    source: "archive",
    now: 1_000
  });

  assert.equal(session.name, "Research bed");
  assert.equal(session.source, "archive");
  assert.equal(session.tabs.length, 1);
  assert.deepEqual(
    {
      title: session.tabs[0].title,
      url: session.tabs[0].url,
      pinned: session.tabs[0].pinned,
      groupLabel: session.tabs[0].groupLabel,
      savedAt: session.tabs[0].savedAt
    },
    {
      title: "Example",
      url: "https://example.com/article",
      pinned: true,
      groupLabel: "Reading",
      savedAt: 1_000
    }
  );
});

test("deduplicates restoration against open tabs and within a session", () => {
  const tabs = [
    toStoredTab({ title: "Open", url: "https://open.example/" }, { now: 1 }),
    toStoredTab({ title: "One", url: "https://one.example/" }, { now: 1 }),
    toStoredTab({ title: "One again", url: "https://ONE.example:443/" }, { now: 1 })
  ];

  const unique = dedupeTabsForRestore(tabs, ["https://open.example/"]);
  assert.equal(unique.length, 1);
  assert.equal(unique[0].url, "https://one.example/");
});

test("calculates every snooze preset from the supplied time", () => {
  const now = new Date(2026, 7, 21, 23, 21, 0, 0).getTime();
  assert.equal(calculateSnoozeTime("15-minutes", now), now + 15 * 60 * 1000);
  assert.equal(calculateSnoozeTime("1-hour", now), now + 60 * 60 * 1000);

  const tomorrow = new Date(calculateSnoozeTime("tomorrow", now));
  assert.equal(tomorrow.getDate(), new Date(now + DAY_MS).getDate());
  assert.equal(tomorrow.getHours(), 9);

  const nextWeek = new Date(calculateSnoozeTime("next-week", now));
  assert.equal(nextWeek.getHours(), 9);
  assert.equal(nextWeek.getDate(), new Date(now + 7 * DAY_MS).getDate());
  assert.throws(() => calculateSnoozeTime("later", now), /valid snooze time/);
});

test("creates snoozes and finds the earliest due item", () => {
  const tab = { title: "Later", url: "https://later.example/" };
  const first = createSnooze({ tab, dueAt: 5_000, now: 1_000 });
  const second = createSnooze({ tab, dueAt: 3_000, now: 1_000 });
  const state = createDefaultState();
  addSnooze(state, first);
  addSnooze(state, second);

  assert.equal(getNextSnoozeDueAt(state), 3_000);
  second.status = "attention";
  assert.equal(getNextSnoozeDueAt(state), 5_000);
  assert.equal(state.snoozes[0].id, second.id);
  assert.throws(
    () => createSnooze({ tab, dueAt: 1_000, now: 1_000 }),
    /future/
  );
});

test("migrates legacy archives and snoozed tabs while repairing partial settings", () => {
  const state = sanitizeState({
    archives: [
      {
        id: "legacy",
        title: "Old garden",
        archived: true,
        archivedAt: 100,
        items: [{ title: "Example", url: "https://example.com/" }]
      }
    ],
    snoozedTabs: [
      {
        id: "later",
        title: "Later",
        url: "https://later.example/",
        wakeAt: 2_000
      }
    ],
    includePinned: true,
    restoreTarget: "current",
    stats: { tabsRestored: 4 }
  });

  assert.equal(state.version, 3);
  assert.equal(state.sessions[0].name, "Old garden");
  assert.equal(state.sessions[0].source, "archive");
  assert.equal(state.snoozes[0].dueAt, 2_000);
  assert.equal(state.settings.includePinned, true);
  assert.equal(state.settings.restoreTarget, "current");
  assert.equal(state.statistics.tabsRestored, 4);
});

test("drops malformed records, duplicate IDs, and invalid setting values", () => {
  const valid = {
    id: "same",
    name: "Keep me",
    tabs: [{ title: "Valid", url: "https://valid.example/" }],
    createdAt: 10
  };
  const state = sanitizeState({
    sessions: [
      valid,
      { ...valid, name: "Duplicate" },
      { id: "bad", tabs: [{ url: "chrome://settings" }] }
    ],
    snoozes: [{ id: "bad", tab: { url: "not a URL" }, dueAt: 4 }],
    settings: { includePinned: "yes", restoreTarget: "somewhere" }
  });

  assert.equal(state.sessions.length, 1);
  assert.equal(state.snoozes.length, 0);
  assert.deepEqual(state.settings, {
    includePinned: false,
    restoreTarget: "new"
  });
});

test("repairs dates outside the JavaScript timestamp range", () => {
  const state = sanitizeState({
    sessions: [
      {
        id: "future",
        name: "Future",
        createdAt: 1e308,
        tabs: [{ title: "Valid", url: "https://valid.example/", savedAt: 1e308 }]
      }
    ],
    snoozes: [
      {
        id: "never",
        dueAt: 1e308,
        tab: { title: "Never", url: "https://never.example/" }
      }
    ],
    statistics: { lastActivityAt: 1e308 },
    history: [{ type: "saved", createdAt: 1e308 }]
  });

  assert.equal(Number.isFinite(new Date(state.sessions[0].createdAt).getTime()), true);
  assert.equal(state.snoozes.length, 0);
  assert.equal(state.statistics.lastActivityAt, null);
  assert.equal(Number.isFinite(new Date(state.history[0].createdAt).getTime()), true);
});

test("caps retained sessions and snoozes", () => {
  const state = createDefaultState();
  for (let index = 0; index < MAX_SESSIONS + 5; index += 1) {
    addSession(
      state,
      createSession({
        name: `Session ${index}`,
        tabs: [{ title: "Tab", url: `https://example.com/${index}` }],
        now: index + 1
      })
    );
  }
  assert.equal(state.sessions.length, MAX_SESSIONS);
  assert.equal(state.sessions[0].name, `Session ${MAX_SESSIONS + 4}`);

  state.snoozes = Array.from({ length: MAX_SNOOZES }, (_, index) =>
    createSnooze({
      tab: { title: "Tab", url: `https://example.com/${index}` },
      dueAt: index + 10_000,
      now: 1
    })
  );
  assert.throws(
    () =>
      addSnooze(
        state,
        createSnooze({
          tab: { title: "Extra", url: "https://extra.example/" },
          dueAt: 999_999,
          now: 1
        })
      ),
    new RegExp(`up to ${MAX_SNOOZES}`)
  );
});

test("caps the total number of tabs retained across sessions", () => {
  const state = createDefaultState();
  for (let index = 0; index < 30; index += 1) {
    addSession(state, {
      id: `session-${index}`,
      name: `Session ${index}`,
      source: "saved",
      tabs: Array.from({ length: MAX_TABS_PER_SESSION }, () => ({})),
      createdAt: index + 1,
      updatedAt: index + 1
    });
  }

  const retainedTabs = state.sessions.reduce(
    (total, session) => total + session.tabs.length,
    0
  );
  assert.ok(retainedTabs <= MAX_TOTAL_SESSION_TABS);
  assert.equal(state.sessions[0].name, "Session 29");
});

test("prunes oldest sessions to stay below the storage byte budget", () => {
  const longPath = "x".repeat(3800);
  const state = sanitizeState({
    sessions: Array.from({ length: 20 }, (_, sessionIndex) => ({
      id: `large-${sessionIndex}`,
      name: `Large ${sessionIndex}`,
      source: "archive",
      createdAt: sessionIndex + 1,
      tabs: Array.from({ length: MAX_TABS_PER_SESSION }, (_, tabIndex) => ({
        id: `tab-${sessionIndex}-${tabIndex}`,
        title: "Large tab",
        url: `https://example.com/${sessionIndex}/${tabIndex}/${longPath}`,
        savedAt: sessionIndex + 1
      }))
    })),
    snoozes: [
      {
        id: "important-snooze",
        dueAt: Date.now() + 60_000,
        tab: { title: "Later", url: "https://later.example/" }
      }
    ]
  });

  assert.ok(getStateByteSize(state) <= MAX_STATE_BYTES);
  assert.equal(state.sessions[0].name, "Large 19");
  assert.ok(state.sessions.length < 20);
  assert.equal(state.snoozes[0].id, "important-snooze");
});
