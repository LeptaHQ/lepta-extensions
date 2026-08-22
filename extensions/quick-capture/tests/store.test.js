import assert from "node:assert/strict";
import test from "node:test";

const stored = {};
let setCalls = 0;
const local = {
  QUOTA_BYTES: 10 * 1024 * 1024,
  async get(key) {
    if (typeof key === "string") {
      return key in stored ? { [key]: structuredClone(stored[key]) } : {};
    }
    return structuredClone(stored);
  },
  async set(values) {
    setCalls += 1;
    Object.assign(stored, structuredClone(values));
  },
  async getBytesInUse() {
    return Buffer.byteLength(JSON.stringify(stored));
  }
};

globalThis.chrome = {
  storage: { local },
  runtime: {}
};

const {
  clearStoredItems,
  createStoredItem,
  getStorageInfo,
  importStoredData,
  initializeStore,
  loadState,
  updateStoredSettings
} = await import("../lib/store.js?store-test");
const {
  buildContextFingerprint,
  createDefaultState,
  createExportData
} = await import("../lib/core.js");

test.beforeEach(async () => {
  for (const key of Object.keys(stored)) {
    delete stored[key];
  }
  await clearStoredItems("all");
  setCalls = 0;
});

test("repeated store initialization repairs once without repeated saves", async () => {
  for (const key of Object.keys(stored)) {
    delete stored[key];
  }
  setCalls = 0;

  await initializeStore();
  assert.equal(setCalls, 1);
  await initializeStore();
  assert.equal(setCalls, 1);
});

test("serializes rapid context captures and stores exactly one duplicate event", async () => {
  const now = Date.now();
  const input = {
    type: "selection",
    text: "One selected sentence",
    title: "Article",
    url: "https://example.com/article",
    selectionContext: {
      pageTitle: "Article",
      pageUrl: "https://example.com/article",
      before: "Before",
      after: "After"
    }
  };
  const fingerprint = await buildContextFingerprint(input);
  const results = await Promise.all([
    createStoredItem(input, { contextFingerprint: fingerprint, now }),
    createStoredItem(input, {
      contextFingerprint: fingerprint,
      now: now + 20
    }),
    createStoredItem(input, {
      contextFingerprint: fingerprint,
      now: now + 40
    })
  ]);
  const state = await loadState();

  assert.equal(state.items.length, 1);
  assert.equal(
    results.filter(({ result }) => result.duplicate).length,
    2
  );
  assert.equal(state.recentContextEvents.length, 1);
});

test("keeps distinct rapid context events", async () => {
  const now = Date.now();
  const first = {
    type: "link",
    text: "https://example.com/a",
    url: "https://example.com/a",
    selectionContext: {
      pageTitle: "First",
      pageUrl: "https://source.example/first"
    }
  };
  const second = {
    ...first,
    selectionContext: {
      pageTitle: "Second",
      pageUrl: "https://source.example/second"
    }
  };

  await Promise.all([
    createStoredItem(first, {
      contextFingerprint: await buildContextFingerprint(first),
      now
    }),
    createStoredItem(second, {
      contextFingerprint: await buildContextFingerprint(second),
      now: now + 10
    })
  ]);

  assert.equal((await loadState()).items.length, 2);
});

test("applies default tags and retention through stored settings", async () => {
  await updateStoredSettings({
    defaultTags: "default, Work",
    autoArchiveDays: 7
  });
  const now = Date.now();
  await createStoredItem(
    {
      type: "note",
      text: "Tagged thought",
      tags: "work, personal"
    },
    { now }
  );
  const state = await loadState();

  assert.deepEqual(state.items[0].tags, ["default", "work", "personal"]);
  assert.equal(state.settings.autoArchiveDays, 7);
});

test("imports a backup and reports real storage usage", async () => {
  const exportedState = createDefaultState();
  exportedState.items.push({
    id: "imported",
    type: "page",
    text: "Example",
    title: "Example",
    url: "https://example.com/",
    tags: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pinned: false,
    archived: false,
    selectionContext: null
  });

  const mutation = await importStoredData(
    JSON.stringify(createExportData(exportedState)),
    "replace"
  );
  const info = await getStorageInfo(mutation.state);

  assert.equal(mutation.result.addedCount, 1);
  assert.equal(mutation.state.items[0].id, "imported");
  assert.ok(info.bytesInUse > 0);
  assert.equal(info.retention.total, 1);
});
