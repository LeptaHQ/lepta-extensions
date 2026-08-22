import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHROME_BIN = process.env.CHROME_BIN;
const TIMEOUT_MS = 20_000;

if (!CHROME_BIN) {
  throw new Error("Set CHROME_BIN to a Chrome or Chrome for Testing executable.");
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pending = new Map();
    this.socket = new WebSocket(webSocketUrl);
    this.ready = new Promise((resolveReady, rejectReady) => {
      this.socket.addEventListener("open", resolveReady, { once: true });
      this.socket.addEventListener("error", rejectReady, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id || !this.pending.has(message.id)) {
        return;
      }
      const { resolveRequest, rejectRequest } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        rejectRequest(new Error(message.error.message));
      } else {
        resolveRequest(message.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId;
    this.nextId += 1;
    const response = new Promise((resolveRequest, rejectRequest) => {
      this.pending.set(id, { resolveRequest, rejectRequest });
    });
    this.socket.send(JSON.stringify({ id, method, params }));
    return response;
  }

  async evaluate(expression) {
    const response = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ||
          response.exceptionDetails.text ||
          "Browser evaluation failed."
      );
    }
    return response.result.value;
  }

  close() {
    this.socket.close();
  }
}

async function waitFor(check, description, timeoutMs = TIMEOUT_MS) {
  const startedAt = Date.now();
  let lastError;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for ${description}${
      lastError ? `: ${lastError.message}` : ""
    }`
  );
}

async function getJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error(`${options.method || "GET"} ${url} returned ${response.status}.`);
  }
  return response.json();
}

async function startFixtureServer() {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/frame.html") {
      response.end(`<!doctype html>
        <html>
          <head><title>Iframe fixture</title></head>
          <body>
            <p id="context">Before <span id="selection">Iframe selected words</span> After</p>
            <a id="link" href="https://example.com/from-iframe">Iframe focused link</a>
          </body>
        </html>`);
      return;
    }
    if (request.url === "/restricted.html") {
      response.end(`<!doctype html>
        <html>
          <head><title>Cross-origin fixture</title></head>
          <body><p>Restricted cross-origin frame</p></body>
        </html>`);
      return;
    }
    const fixturePort = server.address()?.port;
    response.end(`<!doctype html>
      <html>
        <head><title>Quick Capture smoke host</title></head>
        <body>
          <a id="main-link" href="https://example.com/main">Main link</a>
          <iframe id="fixture-frame" src="/frame.html"></iframe>
          <iframe
            id="restricted-frame"
            src="http://localhost:${fixturePort}/restricted.html"
          ></iframe>
        </body>
      </html>`);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, resolveListen);
  });
  const address = server.address();
  return {
    server,
    origin: `http://127.0.0.1:${address.port}`
  };
}

async function stopChrome(chrome) {
  if (chrome.exitCode !== null) {
    return;
  }
  chrome.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => chrome.once("exit", resolveExit)),
    delay(2_000)
  ]);
  if (chrome.exitCode === null) {
    chrome.kill("SIGKILL");
  }
}

const temporaryRoot = await mkdtemp(
  resolve(tmpdir(), "quick-capture-chrome-smoke-")
);
const extensionCopy = resolve(temporaryRoot, "extension");
const profile = resolve(temporaryRoot, "profile");
let chrome;
let fixture;
const clients = [];

try {
  await cp(ROOT, extensionCopy, { recursive: true });
  const manifestPath = resolve(extensionCopy, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  fixture = await startFixtureServer();
  chrome = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${extensionCopy}`,
      `--load-extension=${extensionCopy}`,
      "--remote-debugging-port=0",
      "about:blank"
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );

  chrome.stderr.resume();

  const activePort = await waitFor(async () => {
    const contents = await readFile(resolve(profile, "DevToolsActivePort"), "utf8");
    const [port, browserPath] = contents.trim().split("\n");
    return port && browserPath ? { port: Number(port), browserPath } : null;
  }, "Chrome DevTools endpoint");

  const browser = new CdpClient(
    `ws://127.0.0.1:${activePort.port}${activePort.browserPath}`
  );
  clients.push(browser);

  const extensionTarget = await waitFor(async () => {
    const targets = await getJson(
      `http://127.0.0.1:${activePort.port}/json/list`
    );
    const workers = targets.filter(
      (target) =>
        target.type === "service_worker" &&
        target.url.endsWith("/background.js")
    );
    for (const target of workers) {
      const probe = new CdpClient(target.webSocketDebuggerUrl);
      try {
        const name = await probe.evaluate(
          `chrome.runtime?.getManifest?.().name || ""`
        );
        if (name === "Quick Capture — Local Inbox") {
          return target;
        }
      } finally {
        probe.close();
      }
    }
    return null;
  }, "Quick Capture service worker");
  const extensionId = new URL(extensionTarget.url).hostname;
  const worker = new CdpClient(extensionTarget.webSocketDebuggerUrl);
  clients.push(worker);
  await worker.send("Runtime.enable");
  const apiState = await worker.evaluate(`({
    id: chrome.runtime?.id,
    name: chrome.runtime?.getManifest?.().name,
    permissions: chrome.runtime?.getManifest?.().permissions,
    scripting: typeof chrome.scripting?.executeScript,
    tabs: typeof chrome.tabs?.create
  })`);
  if (apiState.scripting !== "function" || apiState.tabs !== "function") {
    throw new Error(
      `Quick Capture extension APIs are unavailable: ${JSON.stringify(apiState)}`
    );
  }

  await worker.evaluate(
    `chrome.tabs.create({ url: ${JSON.stringify(`${fixture.origin}/`)}, active: true })`
  );
  const hostTarget = await waitFor(async () => {
    const targets = await getJson(
      `http://127.0.0.1:${activePort.port}/json/list`
    );
    return targets.find(
      (target) =>
        target.type === "page" &&
        target.url.startsWith(fixture.origin)
    );
  }, "fixture tab DevTools target");
  const host = new CdpClient(hostTarget.webSocketDebuggerUrl);
  clients.push(host);
  await host.send("Page.enable");
  await host.send("Runtime.enable");
  await waitFor(
    () =>
      host.evaluate(`Boolean(
        document.readyState === "complete" &&
        document.querySelector("#fixture-frame")?.contentDocument?.querySelector("#selection")
      )`),
    "same-origin iframe"
  );

  const selectionSetup = await host.evaluate(`(() => {
    const frame = document.querySelector("#fixture-frame");
    const frameWindow = frame.contentWindow;
    const frameDocument = frame.contentDocument;
    frameWindow.focus();
    const range = frameDocument.createRange();
    range.selectNodeContents(frameDocument.querySelector("#selection"));
    const selection = frameWindow.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      text: selection.toString(),
      frameFocused: frameDocument.hasFocus(),
      topActiveIsFrame: document.activeElement === frame
    };
  })()`);
  assert.equal(selectionSetup.text, "Iframe selected words");
  assert.equal(selectionSetup.topActiveIsFrame, true);

  async function openActionPopup(previousTargetId = "") {
    await browser.send("Target.activateTarget", { targetId: hostTarget.id });
    await worker.evaluate(`chrome.action.openPopup()`);
    const target = await waitFor(async () => {
      const targets = await getJson(
        `http://127.0.0.1:${activePort.port}/json/list`
      );
      return targets.find(
        (candidate) =>
          candidate.id !== previousTargetId &&
          candidate.url === `chrome-extension://${extensionId}/popup.html`
      );
    }, "Quick Capture action popup");
    const popup = new CdpClient(target.webSocketDebuggerUrl);
    clients.push(popup);
    await popup.send("Page.enable");
    await popup.send("Runtime.enable");
    await waitFor(
      () =>
        popup.evaluate(`Boolean(
          document.readyState === "complete" &&
          document.querySelector("#context-loading")?.textContent === "Ready"
        )`),
      "production popup frame context"
    );
    return { popup, target };
  }

  const selectionPopup = await openActionPopup();
  const selectionUi = await selectionPopup.popup.evaluate(`({
    disabled: document.querySelector("#capture-selection").disabled,
    label: document.querySelector("#selection-label").textContent
  })`);
  assert.equal(selectionUi.disabled, false);
  assert.match(selectionUi.label, /Iframe selected words/);
  await selectionPopup.popup.evaluate(
    `document.querySelector("#capture-selection").click()`
  );
  const selectionState = await waitFor(
    () =>
      worker.evaluate(`(async () => {
        const state = (await chrome.storage.local.get("quickCaptureState"))
          .quickCaptureState;
        return state?.items?.length === 1 ? state : null;
      })()`),
    "selection saved by the production popup"
  );
  assert.equal(selectionState.items.length, 1);
  assert.equal(selectionState.items[0].type, "selection");
  assert.equal(selectionState.items[0].text, "Iframe selected words");
  assert.equal(selectionState.items[0].url, `${fixture.origin}/frame.html`);
  await browser.send("Target.closeTarget", {
    targetId: selectionPopup.target.id
  });
  selectionPopup.popup.close();

  await browser.send("Target.activateTarget", { targetId: hostTarget.id });
  const linkSetup = await host.evaluate(`(() => {
    const frame = document.querySelector("#fixture-frame");
    const frameWindow = frame.contentWindow;
    const frameDocument = frame.contentDocument;
    frameWindow.getSelection().removeAllRanges();
    frameWindow.focus();
    frameDocument.querySelector("#link").focus();
    return {
      activeId: frameDocument.activeElement?.id,
      frameFocused: frameDocument.hasFocus(),
      topActiveIsFrame: document.activeElement === frame
    };
  })()`);
  assert.equal(linkSetup.activeId, "link");
  assert.equal(linkSetup.topActiveIsFrame, true);

  const linkPopup = await openActionPopup(selectionPopup.target.id);
  const linkUi = await linkPopup.popup.evaluate(`({
    disabled: document.querySelector("#capture-link").disabled,
    label: document.querySelector("#link-label").textContent
  })`);
  assert.equal(linkUi.disabled, false);
  assert.match(linkUi.label, /Iframe focused link/);
  await linkPopup.popup.evaluate(
    `document.querySelector("#capture-link").click()`
  );
  const finalState = await waitFor(
    () =>
      worker.evaluate(`(async () => {
        const state = (await chrome.storage.local.get("quickCaptureState"))
          .quickCaptureState;
        return state?.items?.length === 2 ? state : null;
      })()`),
    "link saved by the production popup"
  );
  assert.equal(finalState.items.length, 2);
  assert.equal(finalState.items[0].type, "link");
  assert.equal(finalState.items[0].url, "https://example.com/from-iframe");
  assert.equal(
    finalState.items[0].selectionContext.pageUrl,
    `${fixture.origin}/frame.html`
  );

  const alarms = await worker.evaluate(`chrome.alarms.getAll()`);
  const retentionAlarms = alarms.filter(
    (alarm) => alarm.name === "quick-capture-retention"
  );
  assert.equal(retentionAlarms.length, 1);
  assert.equal(retentionAlarms[0].periodInMinutes, 24 * 60);

  console.log(
    `Quick Capture Chrome smoke passed: ${extensionId}, production popup iframe selection + link, ${finalState.items.length} captures, one daily alarm.`
  );
} catch (error) {
  if (chrome?.exitCode !== null && chrome?.exitCode !== undefined) {
    error.message = `${error.message} Chrome exited with ${chrome.exitCode}.`;
  }
  throw error;
} finally {
  for (const client of clients) {
    client.close();
  }
  if (fixture) {
    await new Promise((resolveClose) => fixture.server.close(resolveClose));
  }
  if (chrome) {
    await stopChrome(chrome);
  }
  await rm(temporaryRoot, { recursive: true, force: true });
}
