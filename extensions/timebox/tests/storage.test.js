import assert from "node:assert/strict";
import test from "node:test";

import { STATE_KEY, createDefaultState } from "../lib/core.js";

test("maintained loads do not rewrite already-maintained state", async () => {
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
  await loadState({ maintain: true, now });
  assert.equal(writes, 1, "first maintenance records the current local day");
  await loadState({ maintain: true, now: now + 500 });
  assert.equal(writes, 1, "idle maintenance must not write again");
});
