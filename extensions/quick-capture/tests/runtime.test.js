import assert from "node:assert/strict";
import test from "node:test";

import {
  RETENTION_ALARM,
  RETENTION_PERIOD_MINUTES,
  ensureRetentionAlarm,
  handleRetentionAlarm
} from "../lib/runtime.js";

function createAlarmMock() {
  let current = null;
  const calls = {
    get: 0,
    clear: 0,
    create: []
  };

  return {
    calls,
    alarms: {
      async get(name) {
        calls.get += 1;
        return current?.name === name ? structuredClone(current) : undefined;
      },
      async clear(name) {
        calls.clear += 1;
        const existed = current?.name === name;
        current = null;
        return existed;
      },
      async create(name, options) {
        calls.create.push({ name, options: structuredClone(options) });
        current = { name, ...options };
      }
    }
  };
}

test("repeated worker initialization preserves one daily retention alarm", async () => {
  const mock = createAlarmMock();

  assert.deepEqual(await ensureRetentionAlarm(mock.alarms), {
    created: true,
    rebuilt: false
  });
  assert.deepEqual(await ensureRetentionAlarm(mock.alarms), {
    created: false,
    rebuilt: false
  });
  assert.equal(mock.calls.create.length, 1);
  assert.equal(mock.calls.clear, 0);
  assert.deepEqual(mock.calls.create[0], {
    name: RETENTION_ALARM,
    options: {
      delayInMinutes: RETENTION_PERIOD_MINUTES,
      periodInMinutes: RETENTION_PERIOD_MINUTES
    }
  });
});

test("waits for asynchronous alarm creation before reporting success", async () => {
  let finishCreate;
  let created = false;
  const createFinished = new Promise((resolveCreate) => {
    finishCreate = () => {
      created = true;
      resolveCreate();
    };
  });
  const alarms = {
    async get() {
      return undefined;
    },
    async create() {
      await createFinished;
    }
  };

  let settled = false;
  const scheduling = ensureRetentionAlarm(alarms).then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(created, false);
  finishCreate();
  await scheduling;
  assert.equal(settled, true);
  assert.equal(created, true);
});

test("install and settings changes deliberately rebuild the daily alarm", async () => {
  const mock = createAlarmMock();
  await ensureRetentionAlarm(mock.alarms);

  assert.deepEqual(
    await ensureRetentionAlarm(mock.alarms, { rebuild: true }),
    { created: true, rebuilt: true }
  );
  assert.equal(mock.calls.clear, 1);
  assert.equal(mock.calls.create.length, 2);
});

test("an alarm wake runs retention and badge sync without rescheduling", async () => {
  let retentionCalls = 0;
  let badgeCalls = 0;
  const dependencies = {
    async runRetention() {
      retentionCalls += 1;
    },
    async syncBadge() {
      badgeCalls += 1;
    }
  };

  assert.equal(
    await handleRetentionAlarm({ name: "unrelated" }, dependencies),
    false
  );
  assert.equal(
    await handleRetentionAlarm({ name: RETENTION_ALARM }, dependencies),
    true
  );
  assert.equal(retentionCalls, 1);
  assert.equal(badgeCalls, 1);
});
