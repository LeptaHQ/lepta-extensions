import assert from "node:assert/strict";
import test from "node:test";

import {
  createBlock,
  createDefaultState,
  dateMinuteToTimestamp,
  selectNextEvent
} from "../lib/core.js";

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
