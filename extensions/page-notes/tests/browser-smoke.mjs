import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIRST_SECRET = "private-highlight-token-7fd934";
const SECOND_SECRET = "preopened-highlight-token-28ac51";

function fixtureHtml() {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Page Notes smoke fixture</title>
    <script>
      window.__capturedShadowRoots = [];
      const nativeAttachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(init) {
        const root = nativeAttachShadow.call(this, init);
        window.__capturedShadowRoots.push(root);
        return root;
      };
      window.__constructedPageNotesElements = [];
      for (const name of [
        "page-notes-overlay-root",
        "page-notes-marker-root",
        "page-notes-toast-root"
      ]) {
        customElements.define(
          name,
          class extends HTMLElement {
            constructor() {
              super();
              window.__constructedPageNotesElements.push(name);
            }
          }
        );
      }
      window.navigateToSecond = () => {
        history.pushState({}, "", "/two");
        document.title = "Second smoke fixture";
        document.querySelector("#first").textContent =
          "The first-page selection is intentionally absent now.";
      };
    </script>
    <style>
      body { margin: 60px; font: 20px/1.7 Georgia, serif; }
      p { max-width: 760px; }
    </style>
  </head>
  <body>
    <h1>Local Page Notes fixture</h1>
    <p id="first">Editorial prefix ${FIRST_SECRET} editorial suffix.</p>
    <p id="second">Second prefix ${SECOND_SECRET} second suffix.</p>
  </body>
</html>`;
}

async function getFreePort() {
  const server = createNetServer();
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const { port } = server.address();
  await new Promise((resolvePromise) => server.close(resolvePromise));
  return port;
}

async function waitFor(check, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(
    `Timed out waiting for ${description}${
      lastError ? `: ${lastError.message}` : ""
    }`
  );
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) {
          listener(message.params);
        }
      }
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message));
      } else {
        pending.resolve(message.result);
      }
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        pending.reject(new Error("The Chrome DevTools connection closed."));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolvePromise, reject) => {
      socket.addEventListener("open", resolvePromise, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new CdpClient(socket);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) ?? [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  close() {
    this.socket.close();
  }
}

async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text
    );
  }
  return result.result.value;
}

async function getTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) {
    throw new Error(`Chrome target request failed with ${response.status}.`);
  }
  return response.json();
}

async function findPageNotesWorker(port, extensionId = "") {
  return waitFor(async () => {
    const targets = await getTargets(port);
    const candidates = targets.filter(
      (target) =>
        target.type === "service_worker" &&
        target.url.startsWith("chrome-extension://") &&
        target.url.endsWith("/background.js") &&
        (!extensionId || target.url.includes(`://${extensionId}/`))
    );

    for (const target of candidates) {
      const client = await CdpClient.connect(target.webSocketDebuggerUrl);
      try {
        const manifest = await evaluate(
          client,
          `({
            id: chrome.runtime.id,
            name: chrome.runtime.getManifest().name
          })`
        );
        if (manifest.name.startsWith("Page Notes")) {
          return {
            client,
            extensionId: manifest.id,
            targetId: target.id
          };
        }
      } catch {
        // A service worker can stop while targets are being inspected.
      }
      client.close();
    }
    return null;
  }, "the Page Notes service worker");
}

async function findFixturePage(port, origin) {
  const target = await waitFor(async () => {
    const targets = await getTargets(port);
    return targets.find(
      (candidate) =>
        candidate.type === "page" && candidate.url.startsWith(origin)
    );
  }, "the fixture page");
  return CdpClient.connect(target.webSocketDebuggerUrl);
}

async function openExtensionDriver(port, extensionId) {
  const url = `chrome-extension://${extensionId}/tests/smoke-driver.html`;
  const response = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT" }
  );
  if (!response.ok) {
    throw new Error(`Could not open the extension smoke driver: ${response.status}`);
  }
  const target = await response.json();
  const client = await CdpClient.connect(target.webSocketDebuggerUrl);
  await client.send("Runtime.enable");
  await waitFor(
    () => evaluate(client, `document.readyState === "complete"`),
    "the extension smoke driver"
  );
  return client;
}

async function openExtensionManager(port) {
  const url = "chrome://extensions/";
  const response = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT" }
  );
  if (!response.ok) {
    throw new Error(`Could not open Chrome's extension manager: ${response.status}`);
  }
  const target = await response.json();
  const client = await CdpClient.connect(target.webSocketDebuggerUrl);
  await client.send("Runtime.enable");
  await waitFor(
    () => evaluate(client, `location.href === "chrome://extensions/"`),
    "Chrome's extension manager"
  );
  return client;
}

function workerExpression(expression) {
  return `(async () => { ${expression} })()`;
}

async function getFixtureTabId(worker, origin) {
  return evaluate(
    worker,
    workerExpression(`
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        try {
          const [result] = await chrome.scripting.executeScript({
            target: { tabId: tab.id, frameIds: [0] },
            func: () => location.href
          });
          if (result.result.startsWith(${JSON.stringify(origin)})) {
            return tab.id;
          }
        } catch {
          // Restricted browser tabs cannot be inspected.
        }
      }
      throw new Error("Fixture tab not found.");
    `)
  );
}

async function getRenderStatus(worker, tabId) {
  return evaluate(
    worker,
    workerExpression(`
      return chrome.tabs.sendMessage(
        ${tabId},
        { type: "page-notes:get-render-status" },
        { frameId: 0 }
      );
    `)
  );
}

async function selectText(page, selector, exact) {
  return evaluate(
    page,
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)}).firstChild;
      const start = node.data.indexOf(${JSON.stringify(exact)});
      if (start < 0) throw new Error("Selection text not found.");
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + ${exact.length});
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`
  );
}

async function captureSelection(driver, tabId, exact) {
  return evaluate(
    driver,
    workerExpression(`
      return chrome.runtime.sendMessage({
        type: "page-notes:capture-selection-in-tab",
        tabId: ${tabId},
        frameId: 0,
        expectedText: ${JSON.stringify(exact)}
      });
    `)
  );
}

async function inspectHostPrivacy(page, secret) {
  return evaluate(
    page,
    `(() => {
      const artifacts = [...document.querySelectorAll("[data-page-notes-owned]")]
        .map((element) => ({
          tagName: element.localName,
          shadowRootVisible: element.shadowRoot !== null,
          text: element.textContent,
          attributes: [...element.attributes].map(
            (attribute) => [attribute.name, attribute.value]
          )
        }));
      const highlightKeys = globalThis.CSS?.highlights
        ? [...CSS.highlights.keys()]
        : [];
      return {
        artifactCount: artifacts.length,
        closedRoots: artifacts.every((artifact) => !artifact.shadowRootVisible),
        artifactTextIsEmpty: artifacts.every((artifact) => artifact.text === ""),
        attributesLeakSecret: JSON.stringify(artifacts).includes(${JSON.stringify(
          secret
        )}),
        capturedShadowRootCount: window.__capturedShadowRoots.length,
        customElementConstructionCount:
          window.__constructedPageNotesElements.length,
        artifactTags: artifacts.map((artifact) => artifact.tagName),
        highlightKeys
      };
    })()`
  );
}

function findChrome() {
  const configured = process.env.PAGE_NOTES_CHROME;
  if (configured) {
    return configured;
  }

  if (process.platform === "darwin") {
    return "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  }
  throw new Error(
    "Set PAGE_NOTES_CHROME to a Chrome for Testing or Chromium executable."
  );
}

const chromePath = findChrome();
const profilePath = await mkdtemp(resolve(tmpdir(), "page-notes-smoke-"));
const debuggingPort = await getFreePort();
const fixtureServer = createHttpServer((request, response) => {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(fixtureHtml());
});
await new Promise((resolvePromise, reject) => {
  fixtureServer.once("error", reject);
  fixtureServer.listen(0, "127.0.0.1", resolvePromise);
});
const fixtureOrigin = `http://127.0.0.1:${fixtureServer.address().port}`;
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    `--user-data-dir=${profilePath}`,
    `--remote-debugging-port=${debuggingPort}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--window-size=1200,800",
    `${fixtureOrigin}/one`
  ],
  {
    stdio: ["ignore", "ignore", "pipe"]
  }
);
let chromeError = "";
chrome.stderr.setEncoding("utf8");
chrome.stderr.on("data", (chunk) => {
  chromeError = `${chromeError}${chunk}`.slice(-8_000);
});

let page;
let worker;
let driver;
let manager;
const pageErrors = [];
try {
  await waitFor(
    async () => {
      const response = await fetch(
        `http://127.0.0.1:${debuggingPort}/json/version`
      );
      return response.ok;
    },
    "Chrome DevTools"
  );

  page = await findFixturePage(debuggingPort, fixtureOrigin);
  page.on("Runtime.consoleAPICalled", (event) => {
    if (event.type === "error") {
      pageErrors.push(
        event.args.map((argument) => argument.value ?? argument.description).join(" ")
      );
    }
  });
  page.on("Runtime.exceptionThrown", (event) => {
    pageErrors.push(event.exceptionDetails.exception?.description);
  });
  await page.send("Runtime.enable");
  await page.send("Page.enable");
  const workerInfo = await findPageNotesWorker(debuggingPort);
  worker = workerInfo.client;
  const { extensionId } = workerInfo;
  manager = await openExtensionManager(debuggingPort);
  await evaluate(
    manager,
    workerExpression(`
      await chrome.management.setEnabled(${JSON.stringify(extensionId)}, false);
      return true;
    `)
  );
  worker.close();
  worker = undefined;

  await page.send("Page.navigate", { url: "about:blank" });
  await waitFor(
    () => evaluate(page, `location.href === "about:blank"`),
    "the disabled intermediate page"
  );
  await page.send("Page.navigate", { url: `${fixtureOrigin}/one` });
  await waitFor(
    () =>
      evaluate(
        page,
        `location.href === ${JSON.stringify(
          `${fixtureOrigin}/one`
        )} && document.readyState === "complete"`
      ),
    "the page opened while Page Notes is disabled"
  );
  const legacyRegistryBeforeInjection = await evaluate(
    page,
    `(() => {
      const node = document.querySelector("#first").firstChild;
      const start = node.data.indexOf(${JSON.stringify(FIRST_SECRET)});
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + ${FIRST_SECRET.length});
      CSS.highlights.set("page-notes-amber", new Highlight(range));
      return CSS.highlights.has("page-notes-amber");
    })()`
  );
  assert.equal(legacyRegistryBeforeInjection, true);

  await evaluate(
    manager,
    workerExpression(`
      await chrome.management.setEnabled(${JSON.stringify(extensionId)}, true);
      return true;
    `)
  );
  driver = await openExtensionDriver(debuggingPort, extensionId);
  await evaluate(
    driver,
    workerExpression(`
      return chrome.runtime.sendMessage({ type: "page-notes:get-state" });
    `)
  );
  const tabId = await getFixtureTabId(driver, fixtureOrigin);

  const listenerBeforeInjection = await evaluate(
    driver,
    workerExpression(`
      try {
        return await chrome.tabs.sendMessage(
          ${tabId},
          { type: "page-notes:get-render-status" },
          { frameId: 0 }
        );
      } catch (error) {
        return { missing: true, message: error.message };
      }
    `)
  );
  assert.equal(listenerBeforeInjection.missing, true);

  assert.equal(
    await selectText(page, "#first", FIRST_SECRET),
    FIRST_SECRET
  );
  const firstCapture = await captureSelection(driver, tabId, FIRST_SECRET);
  assert.equal(firstCapture.ok, true, firstCapture.error);
  assert.equal(firstCapture.injected, true);
  const firstEntryId = firstCapture.entry.id;

  const firstRender = await waitFor(async () => {
    const status = await getRenderStatus(driver, tabId);
    return status.highlightCount === 1 && status.rectangleCount > 0
      ? status
      : null;
  }, "the first isolated highlight geometry");
  assert.equal(firstRender.pageKey, `${fixtureOrigin}/one`);

  const privacy = await inspectHostPrivacy(page, FIRST_SECRET);
  assert.ok(privacy.artifactCount > 0);
  assert.equal(privacy.closedRoots, true);
  assert.equal(privacy.artifactTextIsEmpty, true);
  assert.equal(privacy.attributesLeakSecret, false);
  assert.equal(privacy.capturedShadowRootCount, 0);
  assert.equal(privacy.customElementConstructionCount, 0);
  assert.deepEqual([...new Set(privacy.artifactTags)], ["div"]);
  assert.equal(
    privacy.highlightKeys.some((key) => key.startsWith("page-notes")),
    false
  );
  assert.equal(
    await evaluate(
      page,
      `(() => {
        const node = document.querySelector("#first").firstChild;
        const start = node.data.indexOf(${JSON.stringify(FIRST_SECRET)});
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + ${FIRST_SECRET.length});
        CSS.highlights.set("page-notes-amber", new Highlight(range));
        document.querySelector("h1").classList.toggle("legacy-reapply-probe");
        return CSS.highlights.has("page-notes-amber");
      })()`
    ),
    true
  );
  await waitFor(
    () =>
      evaluate(
        page,
        `!CSS.highlights.has("page-notes-amber")`
      ),
    "a resurrected legacy highlight to be cleared"
  );
  const ephemeralReportCount = await waitFor(async () => {
    const reports = await evaluate(
      driver,
      workerExpression(`
        const stored = await chrome.storage.session.get(
          "pageNotesDocumentResolutionsV1"
        );
        return stored.pageNotesDocumentResolutionsV1 ?? [];
      `)
    );
    return reports.some((report) =>
      report.resolutions.some(
        (resolution) => resolution.id === firstEntryId
      )
    )
      ? reports.length
      : 0;
  }, "the ephemeral resolution report");
  await evaluate(
    driver,
    workerExpression(`
      const stored = await chrome.storage.local.get("pageNotesState");
      const state = stored.pageNotesState;
      state.version = 2;
      const entry = state.entries.find(
        (candidate) => candidate.id === ${JSON.stringify(firstEntryId)}
      );
      entry.resolution = {
        status: "resolved",
        reason: "",
        checkedAt: Date.now(),
        resolvedAt: Date.now()
      };
      await chrome.storage.local.set({ pageNotesState: state });
      return true;
    `)
  );
  const liveWorker = await findPageNotesWorker(debuggingPort, extensionId);
  liveWorker.client.close();
  const closeWorkerResponse = await fetch(
    `http://127.0.0.1:${debuggingPort}/json/close/${encodeURIComponent(
      liveWorker.targetId
    )}`
  );
  assert.equal(closeWorkerResponse.ok, true);
  await waitFor(async () => {
    const targets = await getTargets(debuggingPort);
    return !targets.some((target) => target.id === liveWorker.targetId);
  }, "the Page Notes service worker to stop");
  const recoveredResolution = await evaluate(
    driver,
    workerExpression(`
      const snapshot = await chrome.runtime.sendMessage({
        type: "page-notes:get-resolution-snapshot"
      });
      return snapshot.resolutions[${JSON.stringify(firstEntryId)}];
    `)
  );
  assert.equal(recoveredResolution.status, "resolved");
  const migratedState = await evaluate(
    driver,
    workerExpression(`
      const stored = await chrome.storage.local.get("pageNotesState");
      const entry = stored.pageNotesState.entries.find(
        (candidate) => candidate.id === ${JSON.stringify(firstEntryId)}
      );
      return {
        version: stored.pageNotesState.version,
        resolution: entry.resolution
      };
    `)
  );
  assert.equal(migratedState.version, 3);
  assert.equal(migratedState.resolution.status, "pending");
  await evaluate(page, `window.dispatchEvent(new Event("pagehide")); true`);
  await waitFor(async () => {
    const snapshot = await evaluate(
      driver,
      workerExpression(`
        return chrome.runtime.sendMessage({
          type: "page-notes:get-resolution-snapshot"
        });
      `)
    );
    return snapshot.resolutions[firstEntryId] === undefined;
  }, "pagehide to clear the document resolution");
  await evaluate(page, `window.dispatchEvent(new Event("pageshow")); true`);
  const restoredResolution = await waitFor(async () => {
    const snapshot = await evaluate(
      driver,
      workerExpression(`
        return chrome.runtime.sendMessage({
          type: "page-notes:get-resolution-snapshot"
        });
      `)
    );
    return snapshot.resolutions[firstEntryId]?.status === "resolved"
      ? snapshot.resolutions[firstEntryId]
      : null;
  }, "pageshow to restore the document resolution");
  assert.equal(Number.isFinite(firstRender.firstRectangleTop), true);
  await evaluate(
    page,
    `document.querySelector("h1").style.marginBottom = "180px"; true`
  );
  const shiftedRender = await waitFor(async () => {
    const status = await getRenderStatus(driver, tabId);
    return status.firstRectangleTop > firstRender.firstRectangleTop + 80
      ? status
      : null;
  }, "highlight geometry to follow a layout shift");

  const screenshot = await page.send("Page.captureScreenshot", {
    format: "png"
  });
  assert.ok(screenshot.data.length > 1_000);

  await evaluate(page, `window.navigateToSecond(); location.href`);
  const secondPageStatus = await waitFor(async () => {
    const status = await getRenderStatus(driver, tabId);
    return status.pageKey === `${fixtureOrigin}/two` &&
      status.highlightCount === 0 &&
      status.rectangleCount === 0
      ? status
      : null;
  }, "the SPA identity transition");

  const persistedAfterNavigation = await evaluate(
    driver,
    workerExpression(`
      const stored = await chrome.storage.local.get("pageNotesState");
      const entry = stored.pageNotesState.entries.find(
        (candidate) => candidate.id === ${JSON.stringify(firstEntryId)}
      );
      return entry.resolution;
    `)
  );
  assert.equal(persistedAfterNavigation.status, "pending");

  await waitFor(async () => {
    const snapshot = await evaluate(
      driver,
      workerExpression(`
        return chrome.runtime.sendMessage({
          type: "page-notes:get-resolution-snapshot"
        });
      `)
    );
    return snapshot.resolutions[firstEntryId] === undefined;
  }, "the old document resolution report to be cleared");

  await evaluate(page, `window.getSelection().removeAllRanges(); true`);
  const failedCapture = await captureSelection(driver, tabId, "");
  assert.equal(failedCapture.ok, false);
  const failureBadge = await evaluate(
    driver,
    workerExpression(`
      return {
        text: await chrome.action.getBadgeText({ tabId: ${tabId} }),
        title: await chrome.action.getTitle({ tabId: ${tabId} })
      };
    `)
  );
  assert.equal(failureBadge.text, "!");
  assert.match(failureBadge.title, /Select some page text/);

  assert.equal(
    await selectText(page, "#second", SECOND_SECRET),
    SECOND_SECRET
  );
  const secondCapture = await captureSelection(driver, tabId, SECOND_SECRET);
  assert.equal(secondCapture.ok, true, secondCapture.error);
  assert.equal(secondCapture.injected, false);
  assert.equal(secondCapture.entry.url, `${fixtureOrigin}/two`);
  assert.equal(
    await evaluate(
      driver,
      workerExpression(`
        return chrome.action.getBadgeText({ tabId: ${tabId} });
      `)
    ),
    ""
  );

  const postNavigationRender = await waitFor(async () => {
    const status = await getRenderStatus(driver, tabId);
    return status.pageKey === `${fixtureOrigin}/two` &&
      status.highlightCount === 1 &&
      status.rectangleCount > 0
      ? status
      : null;
  }, "the post-navigation highlight");

  const privacyAfterInjection = await inspectHostPrivacy(page, SECOND_SECRET);
  assert.equal(privacyAfterInjection.closedRoots, true);
  assert.equal(privacyAfterInjection.artifactTextIsEmpty, true);
  assert.equal(privacyAfterInjection.attributesLeakSecret, false);
  assert.equal(privacyAfterInjection.capturedShadowRootCount, 0);
  assert.equal(privacyAfterInjection.customElementConstructionCount, 0);
  assert.deepEqual([...new Set(privacyAfterInjection.artifactTags)], ["div"]);
  assert.equal(
    privacyAfterInjection.highlightKeys.some((key) =>
      key.startsWith("page-notes")
    ),
    false
  );

  console.log(
    JSON.stringify(
      {
        chrome: await evaluate(
          driver,
          `navigator.userAgent`
        ),
        extensionId,
        isolatedHighlight: firstRender,
        hostPrivacy: privacy,
        ephemeralResolutionReports: ephemeralReportCount,
        workerRestartResolution: recoveredResolution,
        migratedState,
        lifecycleRestoreResolution: restoredResolution,
        visibleFailureBadge: failureBadge,
        layoutShift: shiftedRender,
        spaNavigation: {
          clearedOldPage: secondPageStatus,
          renderedNewPage: postNavigationRender
        },
        preopenedTabInjection: {
          listenerMissingBeforeInjection: listenerBeforeInjection.missing,
          injectionReported: firstCapture.injected,
          legacyRegistryCleared: !privacy.highlightKeys.includes(
            "page-notes-amber"
          ),
          resurrectedLegacyRegistryCleared: true,
          render: firstRender
        }
      },
      null,
      2
    )
  );
} catch (error) {
  if (pageErrors.length) {
    error.message = `${error.message}\nPage errors:\n${pageErrors.join("\n")}`;
  }
  if (chromeError) {
    error.message = `${error.message}\nChrome stderr:\n${chromeError}`;
  }
  throw error;
} finally {
  page?.close();
  worker?.close();
  driver?.close();
  manager?.close();
  await new Promise((resolvePromise) => fixtureServer.close(resolvePromise));
  chrome.kill("SIGTERM");
  await Promise.race([
    new Promise((resolvePromise) => chrome.once("exit", resolvePromise)),
    new Promise((resolvePromise) => setTimeout(resolvePromise, 2_000))
  ]);
  if (chrome.exitCode === null) {
    chrome.kill("SIGKILL");
    await Promise.race([
      new Promise((resolvePromise) => chrome.once("exit", resolvePromise)),
      new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000))
    ]);
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  await rm(profilePath, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200
  });
}
