import assert from "node:assert/strict";
import { cp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_IDS = ["touch-grass", "sini"];
const STORE_ASSET_ROOT = resolve(
  REPOSITORY_ROOT,
  "store",
  "chrome-web-store"
);
const requestedIds = process.argv.slice(2);
const selectedIds = requestedIds.length ? requestedIds : EXTENSION_IDS;

for (const id of selectedIds) {
  if (!EXTENSION_IDS.includes(id)) {
    throw new Error(`Unknown extension: ${id}`);
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...options
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} failed with status ${result.status}: ${result.stderr.trim()}`
    );
  }
  return result.stdout;
}

await mkdir(resolve(REPOSITORY_ROOT, "dist"), { recursive: true });
await mkdir(resolve(REPOSITORY_ROOT, "store", "downloads"), {
  recursive: true
});

for (const id of selectedIds) {
  const extensionRoot = resolve(REPOSITORY_ROOT, "extensions", id);
  const manifest = JSON.parse(
    await readFile(resolve(extensionRoot, "manifest.json"), "utf8")
  );
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:\.\d+)?$/);

  const versionedArchive = resolve(
    REPOSITORY_ROOT,
    "dist",
    `${id}-${manifest.version}.zip`
  );
  const publicArchive = resolve(
    REPOSITORY_ROOT,
    "store",
    "downloads",
    `${id}.zip`
  );
  const submissionKit = resolve(
    REPOSITORY_ROOT,
    "dist",
    `${id}-chrome-web-store`
  );
  await rm(versionedArchive, { force: true });
  await rm(publicArchive, { force: true });
  await rm(submissionKit, { recursive: true, force: true });

  run(
    "zip",
    [
      "-q",
      "-r",
      "-X",
      versionedArchive,
      ".",
      "-x",
      "README.md",
      "tests/*",
      "scripts/*",
      "*.DS_Store"
    ],
    { cwd: extensionRoot }
  );

  const entries = run("unzip", ["-Z1", versionedArchive])
    .split("\n")
    .filter(Boolean);
  assert.ok(entries.includes("manifest.json"), `${id} manifest is not at ZIP root.`);
  assert.equal(
    entries.some(
      (entry) =>
        entry === "README.md" ||
        entry.startsWith("tests/") ||
        entry.startsWith("scripts/") ||
        entry.includes("../")
    ),
    false,
    `${id} ZIP contains development-only or unsafe paths.`
  );

  const packedManifest = JSON.parse(
    run("unzip", ["-p", versionedArchive, "manifest.json"])
  );
  assert.equal(packedManifest.version, manifest.version);
  assert.equal(packedManifest.name, manifest.name);

  await cp(versionedArchive, publicArchive);
  await mkdir(submissionKit, { recursive: true });
  await cp(
    versionedArchive,
    resolve(submissionKit, basename(versionedArchive))
  );
  await cp(
    resolve(extensionRoot, "assets", "icon-128.png"),
    resolve(submissionKit, `${id}-icon-128.png`)
  );

  const listingAssets = (await readdir(STORE_ASSET_ROOT, {
    withFileTypes: true
  }))
    .filter((entry) => entry.isFile() && entry.name.startsWith(`${id}-`))
    .map((entry) => entry.name);
  assert.ok(
    listingAssets.includes(`${id}-listing.txt`),
    `${id} Chrome Web Store listing copy is missing.`
  );
  assert.ok(
    listingAssets.filter((entry) => entry.endsWith(".png")).length >= 2,
    `${id} needs at least two Chrome Web Store screenshots.`
  );
  await Promise.all(
    listingAssets.map((entry) =>
      cp(resolve(STORE_ASSET_ROOT, entry), resolve(submissionKit, entry))
    )
  );

  console.log(
    `${manifest.name} ${manifest.version}: ${versionedArchive}, ${publicArchive}, and ${submissionKit}`
  );
}
