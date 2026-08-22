import assert from "node:assert/strict";
import test from "node:test";

import { createPriorityFormAction } from "../lib/actions.js";
import {
  MAX_HISTORY,
  UNDO_WINDOW_MS,
  applyDailyRollover,
  canUndoCompletion,
  completePriority,
  editPriority,
  finishTimer,
  formatTimer,
  localDayKey,
  normalizeQuickLinkUrl,
  pauseTimer,
  replacePriority,
  reduceStateAction,
  resolveDailyRollover,
  resumeTimer,
  sanitizeState,
  setPriority,
  startTimer,
  undoCompletion,
  updateSettings
} from "../lib/core.js";

test("uses calendar days in the requested local time zone", () => {
  const timestamp = Date.UTC(2026, 2, 8, 7, 30);
  assert.equal(localDayKey(timestamp, "UTC"), "2026-03-08");
  assert.equal(localDayKey(timestamp, "America/Los_Angeles"), "2026-03-07");
  assert.equal(localDayKey(timestamp, "Asia/Tokyo"), "2026-03-08");
});

test("asks before carrying an unfinished daily priority", () => {
  const createdAt = new Date(2026, 7, 21, 10).getTime();
  const tomorrow = new Date(2026, 7, 22, 8).getTime();
  let state = setPriority({}, { title: "Finish the proposal", deadline: "today" }, createdAt);

  state = applyDailyRollover(state, tomorrow);
  assert.equal(state.current.title, "Finish the proposal");
  assert.equal(state.rollover.pending.fromDay, localDayKey(createdAt));

  state = resolveDailyRollover(state, "carry", tomorrow);
  assert.equal(state.current.dayKey, localDayKey(tomorrow));
  assert.equal(state.rollover.pending, null);
});

test("honors automatic rollover policies without silently carrying in ask mode", () => {
  const createdAt = new Date(2026, 7, 21, 10).getTime();
  const tomorrow = new Date(2026, 7, 22, 8).getTime();
  let carryState = setPriority(
    {},
    { title: "Prepare launch", deadline: "today" },
    createdAt
  );
  carryState = updateSettings(carryState, { rolloverPolicy: "carry" }, createdAt);
  carryState = applyDailyRollover(carryState, tomorrow);
  assert.equal(carryState.current.dayKey, localDayKey(tomorrow));
  assert.equal(carryState.rollover.pending, null);

  let archiveState = setPriority(
    {},
    { title: "Send the memo", deadline: "today" },
    createdAt
  );
  archiveState = updateSettings(
    archiveState,
    { rolloverPolicy: "archive" },
    createdAt
  );
  archiveState = applyDailyRollover(archiveState, tomorrow);
  assert.equal(archiveState.current, null);
  assert.equal(archiveState.history[0].outcome, "expired");
});

test("derives running and paused timers from absolute timestamps", () => {
  let state = setPriority({}, { title: "Draft chapter" }, 1_000);
  state = startTimer(state, { mode: "focus", minutes: 25 }, 10_000);
  assert.equal(state.timer.endsAt, 10_000 + 25 * 60_000);
  assert.equal(formatTimer(state.timer, 10_000 + 5 * 60_000), "20:00");
  const sanitizedLater = sanitizeState(state, 11_000);
  assert.equal(sanitizedLater.timer.remainingMs, state.timer.remainingMs);

  state = pauseTimer(state, 10_000 + 5 * 60_000);
  assert.equal(state.timer.status, "paused");
  assert.equal(state.timer.remainingMs, 20 * 60_000);

  state = resumeTimer(state, 50_000);
  assert.equal(state.timer.endsAt, 50_000 + 20 * 60_000);

  const reopened = sanitizeState(state, state.timer.endsAt + 1);
  assert.equal(reopened.timer.status, "finished");
  assert.equal(reopened.timer.remainingMs, 0);
  assert.equal(finishTimer(reopened, state.timer.endsAt + 1).timer.status, "finished");
});

test("migrates legacy state and sanitizes unsafe values", () => {
  const state = sanitizeState(
    {
      version: 1,
      priority: {
        id: "old-priority",
        title: "  Focus   on   launch  ",
        why: "  It matters. ",
        deadline: "nonsense",
        createdAt: 100
      },
      preferences: {
        theme: "dark",
        rolloverPolicy: "invalid",
        quickLinks: [
          { id: "safe", label: "Docs", url: "https://example.com/docs" },
          { id: "script", label: "Bad", url: "javascript:alert(1)" },
          { id: "credentials", label: "Bad", url: "https://u:p@example.com" }
        ]
      },
      timer: { status: "running", durationMs: -1 }
    },
    200
  );

  assert.equal(state.version, 4);
  assert.equal(state.current.title, "Focus on launch");
  assert.equal(state.current.deadline, "today");
  assert.equal(state.settings.theme, "dark");
  assert.equal(state.settings.rolloverPolicy, "ask");
  assert.deepEqual(state.settings.quickLinks.map((link) => link.label), ["Docs"]);
  assert.equal(state.timer.status, "idle");
});

test("accepts only sanitized http and https quick links", () => {
  assert.equal(
    normalizeQuickLinkUrl("https://example.com/path"),
    "https://example.com/path"
  );
  assert.equal(normalizeQuickLinkUrl("http://localhost:3000"), "http://localhost:3000/");
  assert.throws(() => normalizeQuickLinkUrl("example.com"), /complete URL/);
  assert.throws(() => normalizeQuickLinkUrl("file:///tmp/test"), /http/);
  assert.throws(() => normalizeQuickLinkUrl("javascript:alert(1)"), /http/);
  assert.throws(() => normalizeQuickLinkUrl("https://me:secret@example.com"), /username/);
});

test("bounds and orders imported history", () => {
  const history = Array.from({ length: MAX_HISTORY + 30 }, (_, index) => ({
    id: `entry-${index}`,
    priorityId: `priority-${index}`,
    title: `Priority ${index}`,
    outcome: index % 2 ? "completed" : "replaced",
    startedAt: index,
    endedAt: index
  }));
  const state = sanitizeState({ history }, 1_000);
  assert.equal(state.history.length, MAX_HISTORY);
  assert.equal(state.history[0].endedAt, MAX_HISTORY + 29);
});

test("replaces timestamps outside the JavaScript Date range", () => {
  const state = sanitizeState(
    {
      history: [
        {
          id: "future",
          priorityId: "priority",
          title: "Impossible date",
          outcome: "completed",
          endedAt: Number.MAX_VALUE
        }
      ]
    },
    12_345
  );
  assert.equal(state.history[0].endedAt, 12_345);
  assert.doesNotThrow(() => new Date(state.history[0].endedAt).toISOString());
});

test("serial actions preserve unrelated latest state and reject stale priorities", () => {
  let state = setPriority({}, { title: "Ship the release" }, 1_000);
  const priorityId = state.current.id;
  state = reduceStateAction(
    state,
    {
      type: "settings-update",
      patch: { theme: "dark" }
    },
    2_000
  );
  assert.equal(state.current.id, priorityId);
  assert.equal(state.settings.theme, "dark");
  assert.throws(
    () =>
      reduceStateAction(
        state,
        {
          type: "priority-complete",
          priorityId: "stale-priority"
        },
        3_000
      ),
    /changed in another tab/
  );
});

test("an open edit keeps its original priority identity across a storage update", () => {
  let state = setPriority({}, { title: "Priority A" }, 1_000);
  const openedPriorityId = state.current.id;
  const staleEdit = createPriorityFormAction(
    "edit",
    { title: "Stale edit of A", deadline: "today" },
    openedPriorityId
  );

  state = replacePriority(state, { title: "Priority B" }, 2_000);
  assert.notEqual(state.current.id, openedPriorityId);
  assert.equal(staleEdit.priorityId, openedPriorityId);
  assert.throws(
    () => reduceStateAction(state, staleEdit, 3_000),
    /changed in another tab/
  );
  assert.equal(state.current.title, "Priority B");
});

test("rejects a stale timer start instead of replacing an active timer", () => {
  let state = setPriority({}, { title: "Review the release" }, 1_000);
  const startAction = {
    type: "timer-start",
    priorityId: state.current.id,
    mode: "focus",
    status: "idle",
    startedAt: null
  };
  state = reduceStateAction(state, startAction, 2_000);
  assert.equal(state.timer.status, "running");
  assert.throws(
    () => reduceStateAction(state, startAction, 2_001),
    /timer changed in another tab/
  );
});

test("completes, undoes, edits, and intentionally replaces priorities", () => {
  let state = setPriority(
    {},
    { title: "Write the brief", why: "Unblock the team", deadline: "today" },
    1_000
  );
  const originalId = state.current.id;
  state = editPriority(
    state,
    { title: "Write the launch brief", why: "Unblock the team", deadline: "none" },
    2_000
  );
  assert.equal(state.current.id, originalId);
  assert.equal(state.current.deadline, "none");

  state = completePriority(state, 3_000);
  assert.equal(state.current.completedAt, 3_000);
  assert.equal(state.history[0].outcome, "completed");
  assert.equal(canUndoCompletion(state, 3_000 + UNDO_WINDOW_MS), true);

  state = undoCompletion(state, 3_500);
  assert.equal(state.current.completedAt, null);
  assert.equal(state.history.length, 0);

  state = replacePriority(state, { title: "Review the numbers", deadline: "today" }, 4_000);
  assert.equal(state.current.title, "Review the numbers");
  assert.equal(state.history[0].title, "Write the launch brief");
  assert.equal(state.history[0].outcome, "replaced");

  state = completePriority(state, 5_000);
  assert.throws(
    () => undoCompletion(state, 5_000 + UNDO_WINDOW_MS + 1),
    /undo window/
  );
});

for (const seededCount of [MAX_HISTORY, MAX_HISTORY + 25]) {
  test(`undo restores retained history after completing with ${seededCount} seeded entries`, () => {
    const seededHistory = Array.from({ length: seededCount }, (_, index) => ({
      id: `seed-${index}`,
      priorityId: `seed-priority-${index}`,
      title: `Seed priority ${index}`,
      outcome: "completed",
      startedAt: index,
      endedAt: index
    }));
    const expectedIds = sanitizeState({ history: seededHistory }, 1_000).history.map(
      (entry) => entry.id
    );
    let state = setPriority(
      { history: seededHistory },
      { title: "Boundary priority" },
      2_000
    );

    state = completePriority(state, 3_000);
    assert.equal(state.history.length, MAX_HISTORY);
    assert.equal(state.current.undoEvictedHistory.id, expectedIds.at(-1));

    const reloaded = sanitizeState(
      JSON.parse(JSON.stringify(state)),
      3_000 + 1
    );
    assert.equal(reloaded.current.undoEvictedHistory.id, expectedIds.at(-1));

    state = undoCompletion(reloaded, 3_000 + 2);
    assert.equal(state.history.length, MAX_HISTORY);
    assert.deepEqual(
      state.history.map((entry) => entry.id),
      expectedIds
    );
    assert.equal(state.current.completedAt, null);
    assert.equal(state.current.undoEvictedHistory, null);
  });
}

test("expired undo settles at the retention bound and releases the displaced entry", () => {
  const seededHistory = Array.from({ length: MAX_HISTORY }, (_, index) => ({
    id: `settled-${index}`,
    priorityId: `settled-priority-${index}`,
    title: `Settled priority ${index}`,
    outcome: "completed",
    startedAt: index,
    endedAt: index
  }));
  let state = setPriority(
    { history: seededHistory },
    { title: "Settling completion" },
    2_000
  );
  state = completePriority(state, 3_000);
  const displacedId = state.current.undoEvictedHistory.id;

  state = sanitizeState(state, 3_000 + UNDO_WINDOW_MS + 1);
  assert.equal(state.history.length, MAX_HISTORY);
  assert.equal(state.current.undoEvictedHistory, null);
  assert.equal(state.current.undoUntil, null);
  assert.equal(state.history.some((entry) => entry.id === displacedId), false);
  assert.equal(canUndoCompletion(state, 3_000 + UNDO_WINDOW_MS + 1), false);
});
