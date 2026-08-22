import assert from "node:assert/strict";
import test from "node:test";

import {
  STATE_VERSION,
  applyMaintenance,
  createDefaultState,
  createExportPayload,
  importStatePayload,
  sanitizeStateWithReport
} from "../lib/core.js";

test("migrates legacy day maps and string times into versioned state", () => {
  const legacy = {
    version: 1,
    preferences: {
      workdayStart: "07:30",
      workdayEnd: "17:30",
      allowOverlaps: true
    },
    days: {
      "2026-08-22": {
        blocks: [
          {
            id: "legacy",
            title: "Legacy focus",
            start: "09:15",
            end: "10:00",
            completed: true
          },
          {
            id: "invalid",
            title: "Crosses midnight",
            start: "23:45",
            end: "24:30"
          }
        ]
      }
    }
  };
  const { state, warnings } = sanitizeStateWithReport(legacy, { now: 10_000 });
  assert.equal(state.version, STATE_VERSION);
  assert.equal(state.settings.dayStart, 450);
  assert.equal(state.settings.dayEnd, 1_050);
  assert.equal(state.settings.overlapPolicy, "allow");
  assert.equal(state.blocks.length, 1);
  assert.equal(state.blocks[0].startMinute, 555);
  assert.equal(state.blocks[0].duration, 45);
  assert.equal(state.blocks[0].status, "completed");
  assert.equal(warnings.some((warning) => /Migrated/.test(warning)), true);
});

test("repairs duplicate IDs and drops malformed persisted records", () => {
  const { state, warnings } = sanitizeStateWithReport({
    version: STATE_VERSION,
    blocks: [
      {
        id: "same",
        date: "2026-08-22",
        startMinute: 540,
        duration: 30,
        label: "One"
      },
      {
        id: "same",
        date: "2026-08-22",
        startMinute: 600,
        duration: 30,
        label: "Two"
      },
      {
        id: "bad",
        date: "not-a-date",
        startMinute: 600,
        duration: 30,
        label: "Bad"
      }
    ]
  });
  assert.equal(state.blocks.length, 2);
  assert.notEqual(state.blocks[0].id, state.blocks[1].id);
  assert.equal(warnings.some((warning) => /invalid block/.test(warning)), true);
});

test("round-trips sanitized JSON exports and rejects future versions", () => {
  const payload = createExportPayload({
    version: STATE_VERSION,
    settings: {},
    blocks: [
      {
        id: "one",
        date: "2026-08-22",
        startMinute: 540,
        duration: 30,
        label: "Export me"
      }
    ],
    templates: []
  });

  const imported = importStatePayload(JSON.parse(JSON.stringify(payload)));
  assert.equal(imported.state.blocks[0].label, "Export me");

  assert.throws(
    () =>
      importStatePayload({
        version: STATE_VERSION + 1,
        blocks: []
      }),
    /newer version/
  );
});

test("idle maintenance is stable after the local day is recorded", () => {
  const now = new Date(2026, 7, 22, 12, 0).getTime();
  const initial = createDefaultState(now - 1_000);
  const first = applyMaintenance(initial, now).state;
  const second = applyMaintenance(first, now + 500).state;
  assert.deepEqual(second, first);
});
