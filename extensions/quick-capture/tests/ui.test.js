import assert from "node:assert/strict";
import test from "node:test";

import {
  clearValueIfUnchanged,
  createSingleFlight
} from "../lib/ui.js";

function deferred() {
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

test("rapid keyboard submissions admit exactly one in-flight save", async () => {
  const save = deferred();
  const runSubmission = createSingleFlight();
  let saveCalls = 0;

  const first = runSubmission(async () => {
    saveCalls += 1;
    await save.promise;
    return "saved";
  });
  const repeated = await runSubmission(async () => {
    saveCalls += 1;
    return "duplicate";
  });

  assert.deepEqual(repeated, { accepted: false, value: undefined });
  assert.equal(saveCalls, 1);
  save.resolve();
  assert.deepEqual(await first, { accepted: true, value: "saved" });

  const later = await runSubmission(async () => "next");
  assert.deepEqual(later, { accepted: true, value: "next" });
});

test("a completed save clears only the exact submitted draft snapshot", () => {
  const unchanged = { value: "submitted note" };
  const edited = { value: "newer draft" };

  assert.equal(
    clearValueIfUnchanged(unchanged, "submitted note"),
    true
  );
  assert.equal(unchanged.value, "");
  assert.equal(clearValueIfUnchanged(edited, "submitted note"), false);
  assert.equal(edited.value, "newer draft");
});
