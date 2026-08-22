import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const manifest = JSON.parse(
  await readFile(new URL("../manifest.json", import.meta.url), "utf8")
);

test("loads shared runtimes without exposing web-accessible resources", () => {
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.deepEqual(manifest.content_scripts[0].js, [
    "lib/core-runtime.js",
    "lib/state-runtime.js",
    "content.js"
  ]);
});

test("keeps extension permissions minimal", () => {
  assert.deepEqual(manifest.permissions, [
    "activeTab",
    "clipboardWrite",
    "storage"
  ]);
  assert.equal(manifest.host_permissions, undefined);
});
