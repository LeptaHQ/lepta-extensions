import assert from "node:assert/strict";
import test from "node:test";

test("keeps tab side effects successful when archive or restore bookkeeping is limited", async () => {
  const listeners = {};
  const storage = {};
  const removedTabIds = [];
  const alarms = new Map();
  let failNextStorageSet = false;
  const tabs = [
    {
      id: 1,
      windowId: 7,
      active: true,
      pinned: false,
      groupId: -1,
      title: "Safety",
      url: "https://safe.example/"
    },
    {
      id: 2,
      windowId: 7,
      active: false,
      pinned: false,
      groupId: -1,
      title: "Loading",
      url: "https://old.example/",
      pendingUrl: "https://new.example/"
    },
    ...Array.from({ length: 300 }, (_, index) => ({
      id: index + 3,
      windowId: 7,
      active: false,
      pinned: false,
      groupId: -1,
      title: `Tab ${index + 3}`,
      url: `https://example.com/${index + 3}`
    })),
    {
      id: 303,
      windowId: 7,
      active: false,
      pinned: false,
      groupId: -1,
      title: "Restricted destination",
      url: "https://previous.example/",
      pendingUrl: "chrome://settings"
    },
    {
      id: 304,
      windowId: 7,
      active: false,
      pinned: true,
      groupId: -1,
      title: "Pinned",
      url: "https://pinned.example/"
    }
  ];

  const event = (name) => ({
    addListener(listener) {
      listeners[name] = listener;
    }
  });

  globalThis.chrome = {
    extension: {
      isAllowedFileSchemeAccess: async () => true
    },
    runtime: {
      onMessage: event("message"),
      onInstalled: event("installed"),
      onStartup: event("startup"),
      openOptionsPage: async () => {}
    },
    storage: {
      local: {
        async get(key) {
          return storage[key] ? { [key]: structuredClone(storage[key]) } : {};
        },
        async set(value) {
          if (failNextStorageSet) {
            failNextStorageSet = false;
            throw new Error("QUOTA_BYTES quota exceeded");
          }
          Object.assign(storage, structuredClone(value));
        }
      },
      onChanged: event("storage")
    },
    alarms: {
      async clear(name) {
        return alarms.delete(name);
      },
      async create(name, options) {
        alarms.set(name, options);
      },
      onAlarm: event("alarm")
    },
    tabs: {
      async query(queryInfo) {
        return tabs
          .filter(
            (tab) =>
              (!Number.isInteger(queryInfo.windowId) ||
                tab.windowId === queryInfo.windowId) &&
              (!queryInfo.currentWindow || tab.windowId === 7) &&
              (!queryInfo.active || tab.active)
          )
          .map((tab) => structuredClone(tab));
      },
      async get(tabId) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        if (!tab) {
          throw new Error("No tab with id");
        }
        return structuredClone(tab);
      },
      async remove(tabId) {
        const index = tabs.findIndex((candidate) => candidate.id === tabId);
        if (index < 0) {
          throw new Error("No tab with id");
        }
        tabs.splice(index, 1);
        removedTabIds.push(tabId);
      },
      async create(properties) {
        const tab = {
          id: Math.max(...tabs.map((item) => item.id)) + 1,
          windowId: properties.windowId ?? 7,
          active: properties.active !== false,
          pinned: Boolean(properties.pinned),
          groupId: -1,
          title: "Created",
          url: properties.url ?? "chrome://newtab/"
        };
        tabs.push(tab);
        return structuredClone(tab);
      },
      async update(tabId, changes) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        Object.assign(tab, changes);
        return structuredClone(tab);
      },
      async group() {
        return 12;
      }
    },
    tabGroups: {
      async get() {
        return { title: "" };
      },
      async update() {
        return {};
      }
    },
    windows: {
      async getLastFocused() {
        return { id: 7 };
      },
      async create(properties) {
        const tab = {
          id: Math.max(...tabs.map((item) => item.id)) + 1,
          windowId: 8,
          active: true,
          pinned: false,
          groupId: -1,
          title: "Restored",
          url: properties.url
        };
        tabs.push(tab);
        return { id: 8, tabs: [structuredClone(tab)] };
      }
    }
  };

  await import(`../background.js?archive-test=${Date.now()}`);
  await new Promise((resolve) => setImmediate(resolve));

  const response = await new Promise((resolve) => {
    const keepsChannelOpen = listeners.message(
      {
        type: "archive-window",
        windowId: 7,
        name: "Large window"
      },
      {},
      resolve
    );
    assert.equal(keepsChannelOpen, true);
  });

  assert.equal(response.ok, true);
  assert.equal(response.session.tabs.length, 300);
  assert.equal(response.closedCount, 299);
  assert.equal(response.retentionLimitedCount, 2);
  assert.equal(response.unsupportedCount, 1);
  assert.equal(response.excludedPinnedCount, 1);
  assert.equal(response.safetyTabKept, true);
  assert.equal(response.session.tabs[1].url, "https://new.example/");
  assert.equal(removedTabIds.includes(1), false);
  assert.equal(removedTabIds.includes(301), false);
  assert.equal(removedTabIds.includes(302), false);
  assert.equal(removedTabIds.includes(303), false);
  assert.equal(removedTabIds.includes(304), false);
  assert.deepEqual(
    tabs.map((tab) => tab.id).sort((left, right) => left - right),
    [1, 301, 302, 303, 304]
  );

  failNextStorageSet = true;
  const originalConsoleError = console.error;
  console.error = () => {};
  let restoreResponse;
  try {
    restoreResponse = await new Promise((resolve) => {
      listeners.message(
        {
          type: "restore-session-tab",
          sessionId: response.session.id,
          tabId: response.session.tabs[0].id,
          target: "new"
        },
        {},
        resolve
      );
    });
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(restoreResponse.ok, true);
  assert.equal(restoreResponse.opened, 1);
  assert.match(restoreResponse.warningMessage, /opened successfully/);
  assert.equal(tabs.some((tab) => tab.windowId === 8), true);
});
