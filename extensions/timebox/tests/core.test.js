import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SETTINGS,
  TimeboxValidationError,
  addDays,
  blocksOverlap,
  copyBlocksToDate,
  createBlock,
  createDefaultState,
  createTemplate,
  dateMinuteToTimestamp,
  duplicateBlock,
  getTimelineContext,
  getWeekSummary,
  instantiateTemplate,
  instantiateTemplateWithReport,
  isValidDateKey,
  localDateKey,
  parseTimeValue,
  pruneRetainedDays,
  rolloverIncompleteBlocks,
  setBlockStatus,
  validateBlock
} from "../lib/core.js";

function makeSettings(changes = {}) {
  return { ...DEFAULT_SETTINGS, ...changes };
}

function makeBlock(input = {}, settings = makeSettings(), existing = []) {
  return createBlock(
    {
      date: "2026-08-22",
      startMinute: 9 * 60,
      duration: 30,
      label: "Plan the launch",
      ...input
    },
    settings,
    existing,
    { now: 1_000, idFactory: () => input.id ?? "block-test" }
  );
}

test("uses strict local date identities and minute values", () => {
  assert.equal(isValidDateKey("2024-02-29"), true);
  assert.equal(isValidDateKey("2025-02-29"), false);
  assert.equal(isValidDateKey("08/22/2026"), false);
  assert.equal(parseTimeValue("09:15"), 555);
  assert.equal(parseTimeValue("24:00"), null);
  assert.equal(parseTimeValue("24:00", { allowEndOfDay: true }), 1_440);

  const timestamp = new Date(2026, 7, 22, 23, 30).getTime();
  assert.equal(localDateKey(timestamp), "2026-08-22");
});

test("validates durations, workday bounds, and midnight boundaries", () => {
  const settings = makeSettings({ dayStart: 8 * 60, dayEnd: 18 * 60 });
  assert.equal(
    validateBlock(
      {
        date: "2026-08-22",
        startMinute: 8 * 60,
        duration: 60,
        label: "Valid"
      },
      settings
    ).valid,
    true
  );
  assert.match(
    validateBlock(
      {
        date: "2026-08-22",
        startMinute: 7 * 60 + 45,
        duration: 30,
        label: "Too early"
      },
      settings
    ).errors[0].message,
    /before the workday/
  );
  assert.match(
    validateBlock(
      {
        date: "2026-08-22",
        startMinute: 17 * 60 + 45,
        duration: 30,
        label: "Too late"
      },
      settings
    ).errors[0].message,
    /after the workday/
  );
  const midnight = validateBlock(
    {
      date: "2026-08-22",
      startMinute: 23 * 60 + 45,
      duration: 30,
      label: "Crosses midnight"
    },
    makeSettings({ dayStart: 0, dayEnd: 1_440 })
  );
  assert.equal(midnight.valid, false);
  assert.equal(midnight.errors.some((error) => error.code === "midnight"), true);
  assert.equal(
    validateBlock(
      {
        date: "2026-08-22",
        startMinute: 9 * 60,
        duration: 0,
        label: "No time"
      },
      settings
    ).errors.some((error) => error.code === "duration"),
    true
  );
});

test("rejects or deliberately allows overlaps while adjacent blocks remain valid", () => {
  const first = makeBlock({ id: "first", duration: 60 });
  const overlapping = {
    date: first.date,
    startMinute: first.startMinute + 30,
    duration: 30,
    label: "Collision"
  };
  assert.equal(blocksOverlap(first, overlapping), true);
  assert.throws(
    () => createBlock(overlapping, makeSettings(), [first]),
    (error) =>
      error instanceof TimeboxValidationError &&
      error.errors.some((entry) => entry.code === "overlap")
  );
  assert.doesNotThrow(() =>
    createBlock(overlapping, makeSettings({ overlapPolicy: "allow" }), [first])
  );
  assert.equal(
    validateBlock(
      {
        ...overlapping,
        startMinute: first.startMinute + first.duration
      },
      makeSettings(),
      [first]
    ).valid,
    true
  );
});

test("skipped blocks release their former time for new plans", () => {
  const skipped = makeBlock({ id: "skipped", status: "skipped" });
  assert.doesNotThrow(() =>
    createBlock(
      {
        date: skipped.date,
        startMinute: skipped.startMinute,
        duration: skipped.duration,
        label: "Replacement"
      },
      makeSettings(),
      [skipped]
    )
  );
});

test("duplicates into the next available grid slot when overlaps are rejected", () => {
  const settings = makeSettings();
  const source = makeBlock({ id: "source", duration: 60 }, settings);
  const duplicate = duplicateBlock(source, settings, [source], {
    now: 2_000,
    idFactory: () => "duplicate"
  });

  assert.equal(duplicate.id, "duplicate");
  assert.equal(duplicate.startMinute, source.startMinute + source.duration);
  assert.equal(duplicate.status, "planned");
});

test("duplicate placement can reuse a skipped block slot", () => {
  const settings = makeSettings({ dayEnd: 10 * 60 });
  const source = makeBlock(
    { id: "source", startMinute: 8 * 60, duration: 60 },
    settings
  );
  const skipped = makeBlock(
    {
      id: "skipped",
      startMinute: 9 * 60,
      duration: 60,
      status: "skipped"
    },
    settings
  );
  const duplicate = duplicateBlock(source, settings, [source, skipped], {
    idFactory: () => "duplicate"
  });
  assert.equal(duplicate.startMinute, 9 * 60);
});

test("selects current, next, and free time using absolute local timestamps", () => {
  const date = "2026-08-22";
  const state = createDefaultState();
  state.blocks = [
    makeBlock({ id: "current", date, startMinute: 9 * 60, duration: 30 }),
    makeBlock({ id: "next", date, startMinute: 10 * 60, duration: 45 })
  ];

  const during = getTimelineContext(state, dateMinuteToTimestamp(date, 9 * 60 + 10));
  assert.equal(during.current.block.id, "current");
  assert.equal(during.next.block.id, "next");

  const gap = getTimelineContext(state, dateMinuteToTimestamp(date, 9 * 60 + 40));
  assert.equal(gap.current, null);
  assert.equal(gap.next.block.id, "next");
  assert.equal(gap.freeMinutes, 20);
});

test("bounds pre-workday free time to configured day start", () => {
  const date = "2026-08-22";
  const state = createDefaultState();
  state.settings.dayStart = 8 * 60;
  state.settings.dayEnd = 18 * 60;
  state.blocks = [
    makeBlock({ id: "next", date, startMinute: 10 * 60, duration: 30 })
  ];
  const context = getTimelineContext(
    state,
    dateMinuteToTimestamp(date, 6 * 60)
  );
  assert.equal(context.phase, "before-workday");
  assert.equal(context.freeStartAt, dateMinuteToTimestamp(date, 8 * 60));
  assert.equal(context.freeUntil, dateMinuteToTimestamp(date, 10 * 60));
  assert.equal(context.freeMinutes, 120);
});

test("keeps an explicitly active block current after its planned end", () => {
  const date = "2026-08-22";
  const state = createDefaultState();
  state.blocks = [
    makeBlock({
      id: "overtime",
      date,
      startMinute: 9 * 60,
      duration: 30,
      status: "active",
      startedAt: dateMinuteToTimestamp(date, 9 * 60)
    }),
    makeBlock({ id: "next", date, startMinute: 11 * 60 })
  ];
  const context = getTimelineContext(
    state,
    dateMinuteToTimestamp(date, 10 * 60)
  );
  assert.equal(context.current.block.id, "overtime");
  assert.equal(context.next.block.id, "next");
});

test("restarting a reopened block records a fresh absolute start", () => {
  const completed = {
    ...makeBlock({ id: "completed", status: "completed" }),
    startedAt: 1_000,
    completedAt: 2_000
  };
  const reopened = setBlockStatus(completed, "planned", 3_000);
  const restarted = setBlockStatus(reopened, "active", 4_000);
  assert.equal(reopened.startedAt, null);
  assert.equal(restarted.startedAt, 4_000);
});

test("keeps templates independent and creates fresh dated instances", () => {
  const source = [
    makeBlock({ id: "one", startMinute: 9 * 60 }),
    makeBlock({ id: "two", startMinute: 10 * 60, label: "Deep work" })
  ];
  const ids = ["template-id", "instance-one", "instance-two"];
  const template = createTemplate("Launch day", source, {
    idFactory: () => ids.shift()
  });
  assert.equal("date" in template.blocks[0], false);
  assert.equal("status" in template.blocks[0], false);

  const instances = instantiateTemplate(
    template,
    "2026-08-23",
    makeSettings(),
    [],
    { idFactory: () => ids.shift(), now: 5_000 }
  );
  assert.deepEqual(
    instances.map((block) => block.id),
    ["instance-one", "instance-two"]
  );
  assert.equal(instances.every((block) => block.date === "2026-08-23"), true);
  instances[0].label = "Changed instance";
  assert.equal(template.blocks[0].label, "Plan the launch");
});

test("copies blocks to another day with fresh status and identity", () => {
  const source = [
    makeBlock({
      id: "done",
      status: "completed",
      completedAt: 4_000
    })
  ];
  const copied = copyBlocksToDate(
    source,
    "2026-08-23",
    makeSettings(),
    [],
    { idFactory: () => "copy", now: 5_000 }
  );
  assert.equal(copied[0].id, "copy");
  assert.equal(copied[0].status, "planned");
  assert.equal(copied[0].completedAt, null);
});

test("template reports skip only conflicting blocks under reject policy", () => {
  const existing = [makeBlock({ id: "existing", startMinute: 9 * 60 })];
  const template = createTemplate(
    "Partial",
    [
      makeBlock({ id: "conflict", startMinute: 9 * 60 }),
      makeBlock({ id: "open", startMinute: 10 * 60 })
    ],
    { idFactory: () => "template" }
  );
  const result = instantiateTemplateWithReport(
    template,
    "2026-08-22",
    makeSettings(),
    existing,
    { idFactory: () => "fresh" }
  );
  assert.equal(result.additions.length, 1);
  assert.equal(result.additions[0].startMinute, 10 * 60);
  assert.equal(result.skipped.length, 1);
});

test("rolls only incomplete yesterday blocks and remains idempotent", () => {
  const target = "2026-08-23";
  const state = createDefaultState();
  state.settings.rolloverIncomplete = true;
  state.blocks = [
    makeBlock({ id: "planned", date: addDays(target, -1) }),
    makeBlock({
      id: "completed",
      date: addDays(target, -1),
      startMinute: 10 * 60,
      status: "completed"
    }),
    makeBlock({
      id: "skipped",
      date: addDays(target, -1),
      startMinute: 11 * 60,
      status: "skipped"
    })
  ];
  const first = rolloverIncompleteBlocks(state, target, {
    idFactory: () => "rolled",
    now: 10_000
  });
  assert.equal(first.added.length, 1);
  assert.equal(first.added[0].rolledFromId, "planned");
  assert.equal(first.added[0].status, "planned");

  const second = rolloverIncompleteBlocks(first.state, target, {
    idFactory: () => "rolled-again",
    now: 11_000
  });
  assert.equal(second.added.length, 0);
});

test("retains a bounded window of past days while preserving future plans", () => {
  const today = "2026-08-22";
  const state = createDefaultState();
  state.settings.retentionDays = 7;
  state.blocks = [
    makeBlock({ id: "old", date: addDays(today, -8) }),
    makeBlock({ id: "edge", date: addDays(today, -7), startMinute: 10 * 60 }),
    makeBlock({ id: "future", date: addDays(today, 10), startMinute: 11 * 60 })
  ];
  const result = pruneRetainedDays(state, today, 20_000);
  assert.deepEqual(result.removed.map((block) => block.id), ["old"]);
  assert.deepEqual(
    result.state.blocks.map((block) => block.id),
    ["edge", "future"]
  );
});

test("builds compact week totals for planned and completed time", () => {
  const state = createDefaultState();
  state.settings.weekStarts = "monday";
  state.blocks = [
    makeBlock({
      id: "done",
      date: "2026-08-17",
      duration: 60,
      status: "completed"
    }),
    makeBlock({
      id: "skipped",
      date: "2026-08-17",
      startMinute: 10 * 60,
      duration: 30,
      status: "skipped"
    })
  ];
  const week = getWeekSummary(state, "2026-08-22");
  assert.equal(week[0].date, "2026-08-17");
  assert.equal(week[0].plannedMinutes, 60);
  assert.equal(week[0].completedMinutes, 60);
});
