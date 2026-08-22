import assert from "node:assert/strict";
import test from "node:test";

test("keeps tab side effects successful when archive or restore bookkeeping is limited", async () => {
  const listeners = {};
  const storage = {};
  const removedTabIds = [];
  const alarms = new Map();
  let failNextStorageSet = false;
  let failStorageSetAt = null;
  let storageSetCount = 0;
  let failWindowCreate = false;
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
          storageSetCount += 1;
          if (
            failNextStorageSet ||
            (Number.isInteger(failStorageSetAt) &&
              storageSetCount === failStorageSetAt)
          ) {
            failNextStorageSet = false;
            failStorageSetAt = null;
            throw new Error("QUOTA_BYTES quota exceeded");
          }
          const oldValues = Object.fromEntries(
            Object.keys(value).map((key) => [key, structuredClone(storage[key])])
          );
          Object.assign(storage, structuredClone(value));
          queueMicrotask(() => {
            if (!listeners.storage) {
              return;
            }
            const changes = Object.fromEntries(
              Object.keys(value).map((key) => [
                key,
                {
                  oldValue: oldValues[key],
                  newValue: structuredClone(storage[key])
                }
              ])
            );
            listeners.storage(changes, "local");
          });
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
        const currentTab = structuredClone(tab);
        if (tabId === 2) {
          currentTab.windowId = 8;
        }
        return currentTab;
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
        if (failWindowCreate) {
          throw new Error("Window creation failed");
        }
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
  assert.equal(response.closedCount, 298);
  assert.equal(response.revalidationSkipped, 1);
  assert.equal(response.retentionLimitedCount, 2);
  assert.equal(response.unsupportedCount, 1);
  assert.equal(response.excludedPinnedCount, 1);
  assert.equal(response.safetyTabKept, true);
  assert.equal(response.session.tabs[1].url, "https://new.example/");
  assert.equal(removedTabIds.includes(1), false);
  assert.equal(removedTabIds.includes(2), false);
  assert.equal(removedTabIds.includes(301), false);
  assert.equal(removedTabIds.includes(302), false);
  assert.equal(removedTabIds.includes(303), false);
  assert.equal(removedTabIds.includes(304), false);
  assert.deepEqual(
    tabs.map((tab) => tab.id).sort((left, right) => left - right),
    [1, 2, 301, 302, 303, 304]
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

  const restoredTab = tabs.find(
    (tab) => tab.windowId === 8 && tab.url === response.session.tabs[0].url
  );
  const snoozeResponse = await new Promise((resolve) => {
    listeners.message(
      {
        type: "snooze-tab",
        tabId: restoredTab.id,
        presetId: "15-minutes"
      },
      {},
      resolve
    );
  });
  assert.equal(snoozeResponse.ok, true);
  assert.equal(
    tabs.some((tab) => tab.id === restoredTab.id),
    false
  );

  failStorageSetAt = storageSetCount + 3;
  let snoozeRestoreResponse;
  console.error = () => {};
  try {
    snoozeRestoreResponse = await new Promise((resolve) => {
      listeners.message(
        {
          type: "restore-snooze",
          snoozeId: snoozeResponse.snooze.id,
          target: "new"
        },
        {},
        resolve
      );
    });
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(snoozeRestoreResponse.ok, true);
  assert.equal(snoozeRestoreResponse.opened, 1);
  assert.match(snoozeRestoreResponse.warningMessage, /cleanup will retry/);
  assert.equal(storage.tabGardenState.snoozes.length, 1);
  assert.equal(storage.tabGardenState.snoozes[0].status, "restored");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(alarms.has("tab-garden-snooze-recovery"), true);

  const restoredUrl = snoozeResponse.snooze.tab.url;
  const openedBeforeCleanup = tabs.filter((tab) => tab.url === restoredUrl).length;
  const duplicateRestoreResponse = await new Promise((resolve) => {
    listeners.message(
      {
        type: "restore-snooze",
        snoozeId: snoozeResponse.snooze.id,
        target: "new"
      },
      {},
      resolve
    );
  });
  assert.equal(duplicateRestoreResponse.ok, true);
  assert.equal(duplicateRestoreResponse.opened, 0);
  assert.equal(duplicateRestoreResponse.skipped, 1);
  assert.equal(
    tabs.filter((tab) => tab.url === restoredUrl).length,
    openedBeforeCleanup
  );

  listeners.alarm({ name: "tab-garden-snooze-recovery" });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(storage.tabGardenState.snoozes.length, 0);
  assert.equal(
    tabs.filter((tab) => tab.url === restoredUrl).length,
    openedBeforeCleanup
  );
  assert.equal(alarms.has("tab-garden-snooze-recovery"), false);

  const failingTab = {
    id: Math.max(...tabs.map((tab) => tab.id)) + 1,
    windowId: 7,
    active: false,
    pinned: false,
    groupId: -1,
    title: "Needs recovery",
    url: "https://recovery.example/"
  };
  tabs.push(failingTab);
  const failingSnoozeResponse = await new Promise((resolve) => {
    listeners.message(
      {
        type: "snooze-tab",
        tabId: failingTab.id,
        presetId: "15-minutes"
      },
      {},
      resolve
    );
  });
  assert.equal(failingSnoozeResponse.ok, true);

  failWindowCreate = true;
  failStorageSetAt = storageSetCount + 2;
  let failedRestoreResponse;
  console.error = () => {};
  try {
    failedRestoreResponse = await new Promise((resolve) => {
      listeners.message(
        {
          type: "restore-snooze",
          snoozeId: failingSnoozeResponse.snooze.id,
          target: "new"
        },
        {},
        resolve
      );
    });
  } finally {
    console.error = originalConsoleError;
    failWindowCreate = false;
  }

  assert.equal(
    failedRestoreResponse.ok,
    false,
    JSON.stringify(failedRestoreResponse)
  );
  assert.match(failedRestoreResponse.error, /window creation failed/i);
  assert.match(failedRestoreResponse.error, /recovery is scheduled/i);
  assert.equal(storage.tabGardenState.snoozes[0].status, "restoring");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(alarms.has("tab-garden-snooze-recovery"), true);

  listeners.alarm({ name: "tab-garden-snooze-recovery" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(storage.tabGardenState.snoozes[0].status, "attention");
  assert.match(storage.tabGardenState.snoozes[0].lastError, /interrupted/i);
});
