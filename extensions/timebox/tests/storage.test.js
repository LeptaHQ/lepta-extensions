import assert from "node:assert/strict";
import test from "node:test";

import { STATE_KEY, createDefaultState } from "../lib/core.js";

test("loading existing state is read-only outside the service-worker queue", async () => {
  const now = new Date(2026, 7, 22, 12, 0).getTime();
  const stored = {
    [STATE_KEY]: createDefaultState(now - 1_000)
  };
  let writes = 0;
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: structuredClone(stored[key]) };
        },
        async set(value) {
          writes += 1;
          Object.assign(stored, structuredClone(value));
        },
        async remove(key) {
          delete stored[key];
        }
      }
    }
  };

  const { loadState } = await import(`../lib/storage.js?test=${Date.now()}`);
  await loadState({ now });
  await loadState({ now: now + 500 });
  assert.equal(writes, 0);
});
