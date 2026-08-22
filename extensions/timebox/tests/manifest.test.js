import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function pngDimensions(buffer) {
  assert.deepEqual(
    [...buffer.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
    "file must have a PNG signature"
  );
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  };
}

test("manifest uses only local planner permissions and existing resources", async () => {
  const manifest = JSON.parse(
    await readFile(resolve(ROOT, "manifest.json"), "utf8")
  );
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), [
    "alarms",
    "notifications",
    "storage"
  ]);
  assert.equal("host_permissions" in manifest, false);
  assert.equal(manifest.background.type, "module");

  const resources = new Set([
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ]);
  await Promise.all([...resources].map((path) => access(resolve(ROOT, path))));
});

test("generated icon files have their declared PNG dimensions", async () => {
  for (const size of [16, 32, 48, 128]) {
    const buffer = await readFile(resolve(ROOT, `assets/icon-${size}.png`));
    assert.deepEqual(pngDimensions(buffer), { width: size, height: size });
  }
});

test("planner and popup reference only existing local resources", async () => {
  for (const page of ["planner.html", "popup.html"]) {
    const source = await readFile(resolve(ROOT, page), "utf8");
    const references = [...source.matchAll(/\b(?:href|src)="([^"]+)"/g)].map(
      (match) => match[1]
    );
    assert.equal(
      references.every((reference) => !/^[a-z]+:/i.test(reference)),
      true,
      `${page} must not load remote resources`
    );
    await Promise.all(
      references.map((reference) => access(resolve(ROOT, reference)))
    );
  }
});

test("UI contexts send commands instead of writing full state snapshots", async () => {
  for (const script of ["planner.js", "popup.js"]) {
    const source = await readFile(resolve(ROOT, script), "utf8");
    assert.match(source, /sendStateCommand/);
    assert.doesNotMatch(source, /\bsaveState\b/);
    assert.doesNotMatch(source, /\bloadState\b/);
  }
});
