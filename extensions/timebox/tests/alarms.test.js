import assert from "node:assert/strict";
import test from "node:test";

import {
  createBlock,
  createDefaultState,
  dateMinuteToTimestamp,
  selectNextEvent,
  selectNextEventBatch
} from "../lib/core.js";
import {
  EVENT_DELIVERY_TOLERANCE_MS,
  alarmNameForSchedule,
  validateDueSchedule
} from "../lib/alarms.js";

function stateWithBlock() {
  const state = createDefaultState();
  state.settings.dayStart = 8 * 60;
  state.settings.dayEnd = 18 * 60;
  state.settings.reminderLeadMinutes = 5;
  state.blocks = [
    createBlock(
      {
        id: "focus",
        date: "2026-08-22",
        startMinute: 9 * 60,
        duration: 60,
        label: "Focus"
      },
      state.settings,
      [],
      { idFactory: () => "focus" }
    )
  ];
  return state;
}

test("selects reminder, start, then end as absolute alarm events", () => {
  const state = stateWithBlock();
  const beforeReminder = dateMinuteToTimestamp("2026-08-22", 8 * 60 + 50);
  const afterReminder = dateMinuteToTimestamp("2026-08-22", 8 * 60 + 56);
  const afterStart = dateMinuteToTimestamp("2026-08-22", 9 * 60 + 1);

  assert.deepEqual(selectNextEvent(state, beforeReminder), {
    kind: "reminder",
    blockId: "focus",
    date: "2026-08-22",
    when: dateMinuteToTimestamp("2026-08-22", 8 * 60 + 55)
  });
  assert.equal(selectNextEvent(state, afterReminder).kind, "start");
  assert.equal(selectNextEvent(state, afterStart).kind, "end");
});

test("skips start events for active blocks but still schedules their end", () => {
  const state = stateWithBlock();
  state.blocks[0].status = "active";
  state.blocks[0].startedAt = dateMinuteToTimestamp("2026-08-22", 8 * 60 + 45);
  const event = selectNextEvent(
    state,
    dateMinuteToTimestamp("2026-08-22", 8 * 60 + 50)
  );
  assert.equal(event.kind, "end");
});

test("schedules local midnight maintenance when rollover is enabled", () => {
  const state = createDefaultState();
  state.settings.rolloverIncomplete = true;
  const now = new Date(2026, 7, 22, 23, 45).getTime();
  const event = selectNextEvent(state, now);
  assert.equal(event.kind, "rollover");
  assert.equal(event.date, "2026-08-23");
  assert.equal(event.when, new Date(2026, 7, 23, 0, 0, 1).getTime());
});

test("returns no next event when no block or rollover event exists", () => {
  const state = createDefaultState();
  const now = new Date(2026, 7, 22, 12, 0).getTime();
  const event = selectNextEvent(state, now);
  assert.equal(event, null);
});

test("batches an adjacent block end and start at the same timestamp", () => {
  const state = createDefaultState();
  state.blocks = [
    createBlock(
      {
        id: "first",
        date: "2026-08-22",
        startMinute: 9 * 60,
        duration: 60,
        label: "First"
      },
      state.settings,
      [],
      { idFactory: () => "first" }
    ),
    createBlock(
      {
        id: "second",
        date: "2026-08-22",
        startMinute: 10 * 60,
        duration: 60,
        label: "Second"
      },
      state.settings,
      [],
      { idFactory: () => "second" }
    )
  ];
  const when = dateMinuteToTimestamp("2026-08-22", 10 * 60);
  const schedule = selectNextEventBatch(state, when - 1);
  assert.equal(schedule.when, when);
  assert.deepEqual(
    new Set(schedule.events.map((event) => `${event.kind}:${event.blockId}`)),
    new Set(["end:first", "start:second"])
  );
});

test("batches every simultaneous start when overlaps are deliberately allowed", () => {
  const state = createDefaultState();
  state.settings.overlapPolicy = "allow";
  state.blocks = ["one", "two"].map((id) =>
    createBlock(
      {
        id,
        date: "2026-08-22",
        startMinute: 10 * 60,
        duration: 30,
        label: id
      },
      state.settings,
      [],
      { idFactory: () => id }
    )
  );
  const when = dateMinuteToTimestamp("2026-08-22", 10 * 60);
  const schedule = selectNextEventBatch(state, when - 1);
  assert.deepEqual(
    schedule.events.map((event) => `${event.kind}:${event.blockId}`),
    ["start:one", "start:two"]
  );
});

test("validates alarm token, scheduled time, delivery age, and current status", () => {
  const state = stateWithBlock();
  const when = dateMinuteToTimestamp("2026-08-22", 9 * 60);
  const schedule = selectNextEventBatch(state, when - 1);
  const alarm = {
    name: alarmNameForSchedule(schedule),
    scheduledTime: schedule.when
  };
  assert.deepEqual(
    validateDueSchedule({ alarm, schedule, state, now: when }).events.map(
      (event) => event.kind
    ),
    ["start"]
  );

  assert.equal(
    validateDueSchedule({
      alarm: { ...alarm, name: `${alarm.name}-stale` },
      schedule,
      state,
      now: when
    }).reason,
    "token-mismatch"
  );
  assert.equal(
    validateDueSchedule({
      alarm: { ...alarm, scheduledTime: when + 5_000 },
      schedule,
      state,
      now: when
    }).reason,
    "time-mismatch"
  );
  assert.equal(
    validateDueSchedule({
      alarm,
      schedule,
      state,
      now: when + EVENT_DELIVERY_TOLERANCE_MS + 1
    }).reason,
    "outside-delivery-window"
  );

  const superseded = structuredClone(state);
  superseded.blocks[0].status = "completed";
  assert.equal(
    validateDueSchedule({
      alarm,
      schedule,
      state: superseded,
      now: when
    }).reason,
    "superseded-events"
  );

  const moved = structuredClone(state);
  moved.blocks[0].startMinute += 30;
  assert.equal(
    validateDueSchedule({
      alarm,
      schedule,
      state: moved,
      now: when
    }).reason,
    "superseded-events"
  );
});
