import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await readFile(resolve(ROOT, "manifest.json"), "utf8")
);

test("manifest is local-only MV3 and declares every required surface", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.background.service_worker, "background.js");
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.options_page, "inbox.html");
  assert.equal(manifest.omnibox.keyword, "capture");
  assert.equal("host_permissions" in manifest, false);
  assert.deepEqual(
    [...manifest.permissions].sort(),
    ["activeTab", "alarms", "contextMenus", "scripting", "storage", "tabs"].sort()
  );
});

test("all manifest resources exist", async () => {
  const resources = new Set([
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    ...Object.values(manifest.action.default_icon),
    ...Object.values(manifest.icons)
  ]);

  await Promise.all(
    [...resources].map((resource) => access(resolve(ROOT, resource)))
  );
});

test("all local scripts, styles, and images referenced by HTML exist", async () => {
  for (const htmlFile of ["popup.html", "inbox.html"]) {
    const html = await readFile(resolve(ROOT, htmlFile), "utf8");
    const references = [
      ...html.matchAll(/\b(?:href|src)="([^"]+)"/g)
    ]
      .map((match) => match[1])
      .filter((reference) => !reference.startsWith("#"));

    await Promise.all(
      references.map((reference) => access(resolve(ROOT, reference)))
    );
  }
});

test("generated PNG icons have the declared dimensions", async () => {
  for (const size of [16, 32, 48, 128]) {
    const png = await readFile(resolve(ROOT, `assets/icon-${size}.png`));
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [137, 80, 78, 71, 13, 10, 26, 10]
    );
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
