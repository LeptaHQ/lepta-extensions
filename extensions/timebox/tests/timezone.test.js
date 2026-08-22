import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const coreUrl = new URL("../lib/core.js", import.meta.url).href;

test("rejects New York DST gaps, folds, and transition-crossing blocks", () => {
  const script = `
    import {
      DEFAULT_SETTINGS,
      createDefaultState,
      getTimelineContext,
      validateBlock
    } from ${JSON.stringify(coreUrl)};
    const settings = { ...DEFAULT_SETTINGS, dayStart: 0, dayEnd: 1440 };
    const check = (date, startMinute, duration) =>
      validateBlock({ date, startMinute, duration, label: "DST probe" }, settings);
    const state = createDefaultState();
    state.settings.dayStart = 150;
    state.settings.dayEnd = 1080;
    const boundaryContext = getTimelineContext(
      state,
      new Date(2026, 2, 8, 0, 30).getTime()
    );
    const output = {
      springGap: check("2026-03-08", 150, 30),
      springCross: check("2026-03-08", 90, 120),
      springValid: check("2026-03-08", 210, 30),
      fallFold: check("2026-11-01", 75, 30),
      fallCross: check("2026-11-01", 30, 120),
      fallValid: check("2026-11-01", 180, 30),
      boundaryContext: {
        phase: boundaryContext.phase,
        warningCount: boundaryContext.boundaryWarnings.length,
        resolvedStartHour: new Date(boundaryContext.dayStartAt).getHours()
      }
    };
    console.log(JSON.stringify(output));
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, TZ: "America/New_York" }
  });
  assert.equal(child.status, 0, child.stderr);
  const output = JSON.parse(child.stdout);

  assert.equal(
    output.springGap.errors.some((error) => error.code === "nonexistent-time"),
    true
  );
  assert.equal(
    output.springCross.errors.some((error) => error.code === "dst-transition"),
    true
  );
  assert.equal(output.springValid.valid, true);
  assert.equal(
    output.fallFold.errors.some((error) => error.code === "ambiguous-time"),
    true
  );
  assert.equal(
    output.fallCross.errors.some((error) => error.code === "dst-transition"),
    true
  );
  assert.equal(output.fallValid.valid, true);
  assert.deepEqual(output.boundaryContext, {
    phase: "before-workday",
    warningCount: 1,
    resolvedStartHour: 3
  });
});
