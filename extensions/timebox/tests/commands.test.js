import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SETTINGS,
  TimeboxValidationError,
  createBlock,
  createDefaultState
} from "../lib/core.js";
import {
  applyStateCommand,
  createSerializedStateProcessor
} from "../lib/commands.js";

const DATE = "2026-08-22";
const NOW = new Date(2026, 7, 22, 8, 0).getTime();

function blockInput(label, startMinute) {
  return {
    date: DATE,
    startMinute,
    duration: 30,
    label,
    tag: "",
    color: "cyan"
  };
}

function makeProcessor(initialState) {
  let stored = structuredClone(initialState);
  let saves = 0;
  const processor = createSerializedStateProcessor({
    async load() {
      await new Promise((resolve) => setTimeout(resolve, 4));
      return structuredClone(stored);
    },
    async save(state) {
      await new Promise((resolve) => setTimeout(resolve, 4));
      stored = structuredClone(state);
      saves += 1;
      return structuredClone(stored);
    },
    now: () => NOW,
    idFactory: (() => {
      let next = 0;
      return () => `generated-${++next}`;
    })()
  });
  return {
    processor,
    read: () => structuredClone(stored),
    saves: () => saves
  };
}

test("serializes concurrent full-state commands without losing either block", async () => {
  const harness = makeProcessor(createDefaultState(NOW));
  await Promise.all([
    harness.processor({
      name: "save-block",
      input: blockInput("Planner write", 9 * 60)
    }),
    harness.processor({
      name: "save-block",
      input: blockInput("Popup-adjacent write", 10 * 60)
    })
  ]);

  assert.deepEqual(
    harness.read().blocks.map((block) => block.label),
    ["Planner write", "Popup-adjacent write"]
  );
  assert.equal(harness.saves(), 2);
});

test("preserves a status mutation racing an unrelated planner creation", async () => {
  const initial = createDefaultState(NOW);
  initial.blocks = [
    createBlock(
      { id: "existing", ...blockInput("Existing", 9 * 60) },
      initial.settings,
      [],
      { now: NOW, idFactory: () => "existing" }
    )
  ];
  const harness = makeProcessor(initial);
  await Promise.all([
    harness.processor({
      name: "set-status",
      blockId: "existing",
      status: "completed"
    }),
    harness.processor({
      name: "save-block",
      input: blockInput("New", 10 * 60)
    })
  ]);

  const stored = harness.read();
  assert.equal(stored.blocks.find((block) => block.id === "existing").status, "completed");
  assert.equal(stored.blocks.some((block) => block.label === "New"), true);
});

test("runs maintenance through the same queue without idle rewrites", async () => {
  const harness = makeProcessor(createDefaultState(NOW - 1_000));
  await Promise.all([
    harness.processor({ name: "maintenance" }),
    harness.processor({
      name: "save-block",
      input: blockInput("Queued after maintenance", 9 * 60)
    })
  ]);
  const savesAfterMutation = harness.saves();
  await harness.processor({ name: "maintenance" });
  assert.equal(harness.saves(), savesAfterMutation);
  assert.equal(harness.read().blocks.length, 1);
});

test("rejects restoring a skipped block when its slot was reused", () => {
  const state = createDefaultState(NOW);
  state.settings = { ...DEFAULT_SETTINGS, overlapPolicy: "reject" };
  const skipped = createBlock(
    {
      id: "skipped",
      ...blockInput("Skipped", 9 * 60),
      status: "skipped"
    },
    state.settings,
    [],
    { now: NOW, idFactory: () => "skipped" }
  );
  const replacement = createBlock(
    {
      id: "replacement",
      ...blockInput("Replacement", 9 * 60)
    },
    state.settings,
    [skipped],
    { now: NOW, idFactory: () => "replacement" }
  );
  state.blocks = [skipped, replacement];

  assert.throws(
    () =>
      applyStateCommand(
        state,
        { name: "set-status", blockId: skipped.id, status: "planned" },
        { now: NOW }
      ),
    (error) =>
      error instanceof TimeboxValidationError &&
      error.errors.some((entry) => entry.code === "overlap")
  );
});
