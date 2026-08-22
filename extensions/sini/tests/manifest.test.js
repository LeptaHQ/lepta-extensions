import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));

test("uses a local MV3 side panel with the intended permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, "116");
  assert.deepEqual(manifest.permissions, [
    "alarms",
    "scripting",
    "sidePanel",
    "storage",
    "tabs"
  ]);
  assert.equal(manifest.side_panel.default_path, "sidepanel.html");
  assert.equal("web_accessible_resources" in manifest, false);
});

test("limits persistent access to supported watch services and the join page", () => {
  assert.deepEqual(manifest.host_permissions, [
    "https://*.youtube.com/*",
    "https://youtu.be/*",
    "https://*.netflix.com/*",
    "https://*.disneyplus.com/*",
    "https://*.primevideo.com/*",
    "https://*.amazon.com/*",
    "https://*.amazon.ca/*",
    "https://*.amazon.co.uk/*",
    "https://*.amazon.com.au/*",
    "https://*.amazon.de/*",
    "https://*.amazon.es/*",
    "https://*.amazon.fr/*",
    "https://*.amazon.in/*",
    "https://*.amazon.it/*",
    "https://*.amazon.co.jp/*",
    "https://*.amazon.com.br/*",
    "https://*.amazon.com.mx/*",
    "https://*.hulu.com/*",
    "https://*.max.com/*",
    "https://*.hbomax.com/*",
    "https://extensions.lepta.app/*"
  ]);

  const joinBridge = manifest.content_scripts.find(({ js }) =>
    js?.includes("join.js")
  );
  assert.deepEqual(joinBridge?.matches, [
    "https://extensions.lepta.app/join*"
  ]);
});

test("references only existing packaged resources", async () => {
  const paths = new Set([
    manifest.background.service_worker,
    manifest.side_panel.default_path,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap(({ js = [], css = [] }) => [...js, ...css])
  ]);

  await Promise.all([...paths].map((path) => access(new URL(path, root))));
});
