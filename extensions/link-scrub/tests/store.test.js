import assert from "node:assert/strict";
import test from "node:test";

function createStorage(initialValue) {
  const data = structuredClone(initialValue);
  const writes = [];

  return {
    data,
    writes,
    local: {
      async get(keys) {
        const requestedKeys = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(
          requestedKeys
            .filter((key) => Object.hasOwn(data, key))
            .map((key) => [key, structuredClone(data[key])])
        );
      },
      async set(values) {
        writes.push(structuredClone(values));
        Object.assign(data, structuredClone(values));
      }
    }
  };
}

test("keeps settings and serialized stats on independent storage write paths", async (context) => {
  const storage = createStorage({
    linkScrubState: {
      enabled: true,
      customParameters: ["partner_id"],
      stats: {
        totalParametersRemoved: 5,
        linksCleaned: 2,
        addressesCleaned: 1,
        lastCleanedAt: 100
      }
    }
  });
  const originalChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: storage.local
    }
  };
  context.after(() => {
    if (originalChrome === undefined) {
      delete globalThis.chrome;
    } else {
      globalThis.chrome = originalChrome;
    }
  });

  const store = await import(`../lib/store.js?test=${Date.now()}`);
  const state = await store.loadState();
  assert.equal(state.stats.totalParametersRemoved, 5);
  assert.deepEqual(storage.writes, []);

  storage.data.linkScrubStats = {
    totalParametersRemoved: 9,
    linksCleaned: 4,
    addressesCleaned: 2,
    lastCleanedAt: 200
  };
  state.enabled = false;
  const saved = await store.saveState(state);

  assert.equal(storage.data.linkScrubState.enabled, false);
  assert.equal(storage.data.linkScrubState.stats, undefined);
  assert.equal(storage.data.linkScrubStats.totalParametersRemoved, 9);
  assert.equal(saved.stats.totalParametersRemoved, 9);

  const stats = await store.updateStats((current) => ({
    ...current,
    totalParametersRemoved: current.totalParametersRemoved + 3
  }));
  assert.equal(stats.totalParametersRemoved, 12);
  assert.equal(storage.data.linkScrubStats.totalParametersRemoved, 12);
  assert.equal(storage.data.linkScrubState.enabled, false);
});
