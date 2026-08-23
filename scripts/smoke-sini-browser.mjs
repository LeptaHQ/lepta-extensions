import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

const CHROME =
  process.env.SINI_CHROME ??
  "/Users/cornelius/.copilot/session-state/da97d994-7872-4279-b390-22f488dfe6ae/files/chrome-for-testing/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const EXTENSION = resolve(process.env.SINI_EXTENSION ?? "extensions/sini");
const PLAYER_URL =
  "http://127.0.0.1:4180/scripts/fixtures/sini-player.html?siniFixture=1&id=demo";
const API_ORIGIN = "http://127.0.0.1:8787";
const chromeProcesses = [];
const temporaryPaths = [];

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function stopChrome(chrome) {
  if (chrome.exitCode !== null || chrome.signalCode) {
    return;
  }
  const exited = new Promise((resolveExit) => {
    chrome.once("exit", resolveExit);
  });
  chrome.kill("SIGTERM");
  await Promise.race([exited, delay(3_000)]);
  if (chrome.exitCode === null && !chrome.signalCode) {
    chrome.kill("SIGKILL");
    await Promise.race([exited, delay(2_000)]);
  }
}

async function removeTemporaryPath(path) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!["EBUSY", "ENOTEMPTY"].includes(error?.code) || attempt === 4) {
        throw error;
      }
      await delay(200 * (attempt + 1));
    }
  }
}

async function waitForFile(path, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      return await readFile(path, "utf8");
    } catch {
      await delay(100);
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

class CdpConnection {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = new WebSocket(url);
  }

  async open() {
    await new Promise((resolveOpen, rejectOpen) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener(
        "error",
        () => rejectOpen(new Error("Could not connect to a Chrome target.")),
        { once: true }
      );
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) {
        for (const listener of this.listeners.get(message.method) ?? []) {
          listener(message.params);
        }
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(
          new Error(
            `${message.error.message}${
              message.error.data ? `: ${message.error.data}` : ""
            }`
          )
        );
      } else {
        pending.resolve(message.result);
      }
    });
    return this;
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolveSend, rejectSend) => {
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) ?? new Set();
    listeners.add(listener);
    this.listeners.set(method, listeners);
  }

  close() {
    this.socket.close();
  }
}

async function evaluate(page, expression) {
  const result = await page.connection.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        "Chrome evaluation failed."
    );
  }
  return result.result.value;
}

async function waitFor(page, expression, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await evaluate(page, expression);
    if (lastValue) {
      return lastValue;
    }
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for ${description}; last value: ${String(lastValue)}`
  );
}

async function trustedClick(page, selector) {
  const result = await page.connection.send("Runtime.evaluate", {
    expression: `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled) return false;
      element.click();
      return true;
    })()`,
    userGesture: true,
    returnByValue: true
  });
  assert.equal(
    result.result.value,
    true,
    `Could not click unavailable element ${selector}.`
  );
}

async function waitForTarget(port, predicate, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
      (response) => response.json()
    );
    const match = targets.find(predicate);
    if (match) {
      return match;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function connectPage(target) {
  const connection = await new CdpConnection(target.webSocketDebuggerUrl).open();
  await connection.send("Runtime.enable");
  return { target, connection };
}

async function openPage(port, url) {
  const response = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT" }
  );
  assert.equal(response.ok, true, `Chrome could not open ${url}.`);
  return connectPage(await response.json());
}

async function makeSmokeExtension(label) {
  const root = await mkdtemp(join(tmpdir(), `sini-${label}-extension-`));
  temporaryPaths.push(root);
  await cp(EXTENSION, root, { recursive: true });
  const manifestPath = join(root, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions.push(
    "http://127.0.0.1:4180/*",
    "http://127.0.0.1:8787/*"
  );
  manifest.content_scripts[0].matches.push(
    "http://127.0.0.1:4180/scripts/fixtures/sini-player.html*"
  );
  manifest.content_scripts[1].matches.push(
    "http://127.0.0.1:8787/join*"
  );
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return root;
}

async function launchBrowser(label, displayName, withPlayer, initialUrl = null) {
  const profile = await mkdtemp(join(tmpdir(), `sini-${label}-profile-`));
  temporaryPaths.push(profile);
  const extensionPath = await makeSmokeExtension(label);
  const log = [];
  const chrome = spawn(
    CHROME,
    [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-extensions-file-access-check",
      "--disable-sync",
      "--enable-unsafe-extension-debugging",
      "--metrics-recording-only",
      "--no-default-browser-check",
      "--no-first-run",
      "--password-store=basic",
      "--remote-debugging-port=0",
      "--use-mock-keychain",
      `--user-data-dir=${profile}`,
      "--window-position=-2000,-2000",
      "--window-size=1100,760",
      "about:blank"
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  chrome.stderr.setEncoding("utf8");
  chrome.stderr.on("data", (chunk) => log.push(chunk));
  chromeProcesses.push(chrome);

  const activePort = await waitForFile(join(profile, "DevToolsActivePort"));
  const [portLine, browserPath] = activePort.trim().split("\n");
  const port = Number(portLine);
  assert.equal(Number.isInteger(port), true, `${label} Chrome exposed no port.`);
  const browser = await new CdpConnection(
    `ws://127.0.0.1:${port}${browserPath}`
  ).open();
  const { id: extensionId } = await browser.send("Extensions.loadUnpacked", {
    path: extensionPath
  });
  assert.ok(extensionId, `${label} extension did not load.`);

  const startupPage = await openPage(
    port,
    initialUrl ?? (withPlayer ? PLAYER_URL : "about:blank")
  );
  const runtimeExceptions = [];
  startupPage.connection.on(
    "Runtime.exceptionThrown",
    ({ exceptionDetails }) => {
      runtimeExceptions.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text ?? ""
      );
    }
  );
  if (withPlayer) {
    try {
      await waitFor(
        startupPage,
        `document.querySelector("#player")?.readyState >= 2`,
        `${label} seekable player`,
        25_000
      );
    } catch (error) {
      const playerState = await evaluate(
        startupPage,
        `(() => {
          const video = document.querySelector("#player");
          return {
            readyState: video?.readyState,
            networkState: video?.networkState,
            duration: video?.duration,
            currentSrc: video?.currentSrc,
            error: video?.error?.message ?? null
          };
        })()`
      );
      throw new Error(`${error.message}; player: ${JSON.stringify(playerState)}`);
    }
  }
  const { targetInfos } = await browser.send("Target.getTargets", {
    filter: [{}]
  });
  const startupTab = targetInfos.find(
    (target) =>
      target.type === "tab" &&
      (initialUrl
        ? target.url.includes("/join")
        : withPlayer
          ? target.url.includes("sini-player.html")
          : target.url === "about:blank")
  );
  assert.ok(startupTab, `${label} startup tab was not found.`);
  await browser.send("Extensions.triggerAction", {
    id: extensionId,
    targetId: startupTab.targetId
  });
  const panelTarget = await waitForTarget(
    port,
    (target) =>
      target.type === "page" &&
      target.url === `chrome-extension://${extensionId}/sidepanel.html`,
    `${label} actual side panel`
  );
  const sidepanel = await connectPage(panelTarget);
  await waitFor(
    sidepanel,
    `Boolean(document.querySelector("#createButton"))`,
    `${label} side-panel UI`
  );
  await evaluate(
    sidepanel,
    `chrome.storage.local.set({
      siniProfile: {
        version: 1,
        clientId: ${JSON.stringify(`smoke-${label}-client-1234`)},
        displayName: ${JSON.stringify(displayName)},
        activeRoom: null,
        apiOrigin: ${JSON.stringify(API_ORIGIN)}
      }
    })`
  );

  const workerTarget = await waitForTarget(
    port,
    (target) =>
      target.type === "service_worker" &&
      target.url === `chrome-extension://${extensionId}/background.js`,
    `${label} Sini service worker`
  );
  await browser.send("Target.closeTarget", { targetId: workerTarget.id });
  await delay(300);

  return {
    label,
    displayName,
    extensionId,
    port,
    browser,
    chrome,
    log,
    runtimeExceptions,
    player: withPlayer ? startupPage : null,
    startupPage,
    sidepanel
  };
}

async function tabTarget(browser, urlFragment) {
  const { targetInfos } = await browser.send("Target.getTargets", {
    filter: [{}]
  });
  return targetInfos.find(
    (target) => target.type === "tab" && target.url.includes(urlFragment)
  );
}

async function openSidePanel(client, tabUrlFragment) {
  if (client.sidepanel) {
    return;
  }
  const target = await tabTarget(client.browser, tabUrlFragment);
  assert.ok(target, `${client.label} tab target was not found.`);
  await client.browser.send("Extensions.triggerAction", {
    id: client.extensionId,
    targetId: target.targetId
  });
  const panelTarget = await waitForTarget(
    client.port,
    (candidate) =>
      candidate.type === "page" &&
      candidate.url ===
        `chrome-extension://${client.extensionId}/sidepanel.html`,
    `${client.label} actual side panel`
  );
  client.sidepanel = await connectPage(panelTarget);
  await waitFor(
    client.sidepanel,
    `Boolean(document.querySelector("#createButton"))`,
    `${client.label} side-panel UI`
  );
}

async function currentPlayer(client) {
  const target = await waitForTarget(
    client.port,
    (candidate) =>
      candidate.type === "page" &&
      candidate.url.includes("sini-player.html?siniFixture=1&id=demo"),
    `${client.label} shared player`
  );
  if (client.player?.target.id === target.id) {
    return client.player;
  }
  client.player?.connection.close();
  client.player = await connectPage(target);
  await waitFor(
    client.player,
    `document.querySelector("#player")?.readyState >= 2`,
    `${client.label} loaded shared player`,
    25_000
  );
  return client.player;
}

async function closeServiceWorker(client) {
  const { targetInfos } = await client.browser.send("Target.getTargets", {
    filter: [{}]
  });
  const target = targetInfos.find(
    (candidate) =>
      candidate.type === "service_worker" &&
      candidate.url ===
        `chrome-extension://${client.extensionId}/background.js`
  );
  assert.ok(target, `${client.label} service worker was not active.`);
  await client.browser.send("Target.closeTarget", { targetId: target.targetId });
}

async function setPlayOverride(client, mode) {
  const installed = await evaluate(
    client.sidepanel,
    `(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true
      });
      if (!tab?.id) return false;
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "ISOLATED",
        func: (playMode) => {
          const video = document.querySelector("#player");
          if (!video) return false;
          if (playMode) {
            if (!globalThis.__siniSmokeOriginalPlay) {
              globalThis.__siniSmokeOriginalPlay = video.play;
            }
            const originalPlay = globalThis.__siniSmokeOriginalPlay;
            if (playMode === "pending") {
              video.play = function (...args) {
                const started = originalPlay.call(this, ...args);
                void Promise.resolve(started).catch(() => {});
                return new Promise(() => {});
              };
            } else if (playMode === "noop") {
              video.play = () => Promise.resolve();
            } else if (playMode === "delayed") {
              video.play = function (...args) {
                return new Promise((resolvePlay, rejectPlay) => {
                  setTimeout(() => {
                    Promise.resolve(originalPlay.call(this, ...args)).then(
                      resolvePlay,
                      rejectPlay
                    );
                  }, 1_000);
                });
              };
            }
          } else if (globalThis.__siniSmokeOriginalPlay) {
            video.play = globalThis.__siniSmokeOriginalPlay;
            delete globalThis.__siniSmokeOriginalPlay;
          }
          return true;
        },
        args: [${JSON.stringify(mode)}]
      });
      return result === true;
    })()`
  );
  assert.equal(installed, true, `${client.label} play override was not applied.`);
}

function value(input) {
  return JSON.stringify(input);
}

let host;
let guest;
let roomCode;

try {
  host = await launchBrowser("host", "Maya", true);
  await openSidePanel(host, "sini-player.html");
  await evaluate(
    host.sidepanel,
    `(() => {
      const input = document.querySelector("#displayName");
      input.value = "Maya";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#createButton").click();
      return true;
    })()`
  );
  roomCode = await waitFor(
    host.sidepanel,
    `document.querySelector("#roomView").hidden === false &&
      document.querySelector("#connectionPill span").textContent === "Connected"
      ? document.querySelector("#roomCodeLabel").textContent
      : ""`,
    "host room creation",
    20_000
  );
  assert.match(roomCode, /^[A-HJ-NP-Z2-9]{8}$/);

  guest = await launchBrowser("guest", "Leo", true);
  const invite = await openPage(
    guest.port,
    `${API_ORIGIN}/join.html?room=${roomCode}`
  );
  guest.player.connection.close();
  await guest.browser.send("Target.closeTarget", {
    targetId: guest.player.target.id
  });
  guest.player = null;
  await waitFor(
    invite,
    `Boolean(document.querySelector("#openSiniButton")) &&
      !document.querySelector("#openSiniButton").disabled &&
      document.querySelector("#openSiniButton").textContent.includes("Join party and open") &&
      document.querySelector("#joinStatus").dataset.tone !== "error"`,
    "clear, actionable invite page"
  );
  await evaluate(
    invite,
    `(() => {
      const input = document.querySelector("#joinDisplayName");
      input.value = "Leo";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`
  );
  await trustedClick(invite, "#openSiniButton");

  const joinedPanelTarget = await waitForTarget(
    guest.port,
    (candidate) =>
      candidate.type === "page" &&
      candidate.url ===
        `chrome-extension://${guest.extensionId}/sidepanel.html`,
    "guest side panel opened by invite link",
    20_000
  );
  guest.sidepanel.connection.close();
  guest.sidepanel = await connectPage(joinedPanelTarget);
  const inviteResult = await waitFor(
    invite,
    `(() => {
      const text = document.querySelector("#joinStatus").textContent;
      return text.startsWith("Joined.") ? text : "";
    })()`,
    "invite bridge response",
    20_000
  );
  assert.match(inviteResult, /Joined/i, `Invite failed: ${inviteResult}`);
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#roomView").hidden === false &&
      document.querySelector("#connectionPill span").textContent === "Connected" &&
      document.querySelector("#roomCodeLabel").textContent === ${value(roomCode)}`,
    "guest joined shared room",
    20_000
  );
  await waitFor(
    invite,
    `location.pathname.includes("sini-player.html") ||
      document.querySelector("#joinStatus")?.textContent.includes("Joined")`,
    "invite-link join confirmation"
  );
  await waitFor(
    host.sidepanel,
    `document.querySelector("#peopleCount").textContent.startsWith("2 ")`,
    "two-person presence"
  );

  const guestPlayer = await currentPlayer(guest);
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#bindTabButton").hidden`,
    "automatic guest player binding",
    20_000
  );
  await delay(1_200);
  assert.equal(
    await evaluate(
      guest.sidepanel,
      `document.querySelector("#syncStatus").textContent.includes("paused during this ad")`
    ),
    false,
    "A visible Hulu-style timeline marker was mistaken for an active ad."
  );

  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "host play"
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "guest synchronized play"
  );
  assert.ok(
    await evaluate(
      guestPlayer,
      `document.querySelector("#player").readyState >= HTMLMediaElement.HAVE_FUTURE_DATA`
    ),
    "Guest player lacked future data before the false-stall regression."
  );
  await evaluate(
    guestPlayer,
    `document.querySelector("#player").dispatchEvent(new Event("stalled")); true`
  );
  await delay(1_200);
  assert.equal(
    await evaluate(
      guest.sidepanel,
      `document.querySelector("#syncStatus").textContent.includes("finish buffering")`
    ),
    false,
    "A stale event marked a ready, playing video as buffering."
  );
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "rapid host pause"
  );
  await waitFor(
    guestPlayer,
    `document.querySelector("#player").paused`,
    "rapid synchronized pause"
  );
  await setPlayOverride(guest, "pending");
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "host play with guest pending"
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "guest play with a pending play promise"
  );
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    guestPlayer,
    `document.querySelector("#player").paused`,
    "guest pause while its previous play promise is pending",
    5_000
  );
  await setPlayOverride(guest, null);
  await setPlayOverride(guest, "delayed");
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "host play before delayed guest playback"
  );
  await delay(250);
  assert.equal(
    await evaluate(guestPlayer, `document.querySelector("#player").paused`),
    true,
    "Guest playback started before its delayed play request."
  );
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "host pause before delayed guest playback"
  );
  await delay(1_500);
  assert.equal(
    await evaluate(guestPlayer, `document.querySelector("#player").paused`),
    true,
    "An old delayed Play overrode a newer Pause."
  );
  await setPlayOverride(guest, null);
  await setPlayOverride(guest, "noop");
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "host resume after rapid pause"
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "guest resume through the Hulu control fallback"
  );
  await setPlayOverride(guest, null);
  await delay(1_200);
  const hostPlayingTime = await evaluate(
    host.player,
    `document.querySelector("#player").currentTime`
  );
  const guestPlayingTime = await evaluate(
    guestPlayer,
    `document.querySelector("#player").currentTime`
  );
  const playingDrift = Math.abs(hostPlayingTime - guestPlayingTime);
  assert.ok(playingDrift < 1.25, `Playing drift was ${playingDrift.toFixed(3)}s.`);

  await evaluate(
    guestPlayer,
    `(() => {
      document.querySelector("#adMarker").hidden = false;
      return true;
    })()`
  );
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#syncStatus").textContent.includes("paused during this ad")`,
    "guest-local active ad detection",
    5_000
  );
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "host pause while guest is in an ad"
  );
  await delay(500);
  assert.equal(
    await evaluate(guestPlayer, `document.querySelector("#player").paused`),
    false,
    "Guest playback changed while its local ad was active."
  );
  const adHoldResponse = await fetch(
    `${API_ORIGIN}/api/sini/rooms/${roomCode}/meta`
  );
  const adHold = await adHoldResponse.json();
  assert.equal(adHold.room.playback.paused, true);
  assert.equal(adHold.room.playback.ad, false);
  assert.equal(adHold.room.playback.buffering, false);
  await evaluate(
    guestPlayer,
    `(() => {
      document.querySelector("#adMarker").hidden = true;
      return true;
    })()`
  );
  await waitFor(
    guestPlayer,
    `document.querySelector("#player").paused`,
    "guest catch-up after its local ad",
    5_000
  );
  const resetAt = await evaluate(
    host.player,
    `(() => {
      document.querySelector("#player").currentTime = 0.25;
      return document.querySelector("#player").currentTime;
    })()`
  );
  assert.ok(
    Math.abs(resetAt - 0.25) < 0.1,
    `Host player rejected the pre-control reset: ${resetAt}.`
  );
  await waitFor(
    guestPlayer,
    `Math.abs(document.querySelector("#player").currentTime - 0.25) < 1.3`,
    "pre-everyone-mode synchronized reset"
  );
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "host resume after guest local ad"
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "guest resume after local ad"
  );

  await evaluate(
    host.sidepanel,
    `(() => {
      const select = document.querySelector("#controlMode");
      select.value = "everyone";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`
  );
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#controlMode").value === "everyone"`,
    "everyone control mode"
  );
  await evaluate(
    guestPlayer,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "guest synchronized pause in everyone mode"
  );
  await delay(8_500);
  assert.equal(
    await evaluate(host.player, `document.querySelector("#player").paused`),
    true,
    "Host resumed after a non-authoritative heartbeat."
  );
  assert.equal(
    await evaluate(guestPlayer, `document.querySelector("#player").paused`),
    true,
    "Guest resumed after its synchronized pause."
  );
  await evaluate(
    guestPlayer,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "guest synchronized play in everyone mode"
  );
  await evaluate(
    host.sidepanel,
    `(() => {
      const select = document.querySelector("#controlMode");
      select.value = "host";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`
  );
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#controlMode").value === "host"`,
    "host-only control mode restored"
  );

  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "host pause"
  );
  await waitFor(
    guestPlayer,
    `document.querySelector("#player").paused`,
    "guest synchronized pause"
  );
  const pausedAt = await evaluate(
    guestPlayer,
    `document.querySelector("#player").currentTime`
  );
  await delay(900);
  const pausedLater = await evaluate(
    guestPlayer,
    `document.querySelector("#player").currentTime`
  );
  assert.ok(
    Math.abs(pausedLater - pausedAt) < 0.15,
    "Guest timeline continued after synchronized pause."
  );

  const duration = await evaluate(
    host.player,
    `document.querySelector("#player").duration`
  );
  const seekTarget = Math.min(7, Math.max(2, duration / 2));
  const seekSetAt = await evaluate(
    host.player,
    `(() => {
      const video = document.querySelector("#player");
      video.currentTime = ${seekTarget};
      return video.currentTime;
    })()`
  );
  assert.ok(
    Math.abs(seekSetAt - seekTarget) < 0.25,
    `Host player rejected the seek target: ${seekSetAt}.`
  );
  await delay(500);
  const seekMetaResponse = await fetch(
    `${API_ORIGIN}/api/sini/rooms/${roomCode}/meta`
  );
  const seekMeta = await seekMetaResponse.json();
  assert.ok(
    Math.abs(seekMeta.room.playback.position - seekTarget) < 0.75,
    `Room did not accept the host seek: ${JSON.stringify(
      seekMeta.room.playback
    )}.`
  );
  await waitFor(
    guestPlayer,
    `Math.abs(document.querySelector("#player").currentTime - ${seekTarget}) < 1.25`,
    "guest synchronized seek"
  );

  await evaluate(
    guest.sidepanel,
    `(() => {
      const input = document.querySelector("#chatInput");
      input.value = "Pause, play, and sharing all landed.";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#chatForm").requestSubmit();
      return true;
    })()`
  );
  await waitFor(
    host.sidepanel,
    `[...document.querySelectorAll(".chat-message p")].some(
      (node) => node.textContent === "Pause, play, and sharing all landed."
    )`,
    "cross-browser chat"
  );

  await evaluate(
    guest.sidepanel,
    `document.querySelector('[data-reaction="🍿"]').click(); true`
  );
  await waitFor(
    host.sidepanel,
    `document.querySelector("#miniReaction").textContent === "🍿"`,
    "cross-browser reaction"
  );

  await evaluate(
    host.player,
    `(() => {
      document.querySelector("#player").currentTime = 0.25;
      return true;
    })()`
  );
  await waitFor(
    guestPlayer,
    `Math.abs(document.querySelector("#player").currentTime - 0.25) < 1`,
    "pre-countdown synchronized reset"
  );
  await evaluate(
    host.sidepanel,
    `document.querySelector("#countdownButton").click(); true`
  );
  await waitFor(
    host.player,
    `Boolean(document.querySelector("[data-sini-overlay]"))`,
    "host countdown overlay"
  );
  await waitFor(
    guestPlayer,
    `Boolean(document.querySelector("[data-sini-overlay]"))`,
    "guest countdown overlay"
  );
  await waitFor(
    host.player,
    `!document.querySelector("#player").paused`,
    "countdown host play",
    10_000
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "countdown guest play",
    10_000
  );
  await delay(1_600);

  await evaluate(
    guestPlayer,
    `document.querySelector("#player").pause(); true`
  );
  await waitFor(
    guestPlayer,
    `!document.querySelector("#player").paused`,
    "host-only correction after guest pause",
    7_000
  );
  assert.equal(
    await evaluate(host.player, `document.querySelector("#player").paused`),
    false,
    "Guest control incorrectly paused the host."
  );

  await closeServiceWorker(guest);
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#connectionPill span").textContent === "Connected"`,
    "guest service-worker reconnect",
    20_000
  );
  await waitFor(
    host.sidepanel,
    `document.querySelector("#peopleCount").textContent.startsWith("2 ")`,
    "presence after guest reconnect",
    20_000
  );

  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await waitFor(
    host.player,
    `document.querySelector("#player").paused`,
    "post-reconnect host pause"
  );
  await waitFor(
    guestPlayer,
    `document.querySelector("#player").paused`,
    "post-reconnect guest pause"
  );

  await evaluate(
    guest.sidepanel,
    `document.querySelector("#leaveButton").click(); true`
  );
  await waitFor(
    guest.sidepanel,
    `document.querySelector("#landingView").hidden === false`,
    "guest leave"
  );
  await waitFor(
    host.sidepanel,
    `document.querySelector("#peopleCount").textContent.startsWith("1 ")`,
    "host presence after guest leave"
  );

  await host.sidepanel.connection.send("Runtime.evaluate", {
    expression: "setTimeout(() => chrome.runtime.reload(), 0); true",
    returnByValue: true
  });
  await delay(500);
  await evaluate(
    host.player,
    `document.querySelector("#togglePlayback").click(); true`
  );
  await delay(8_500);
  assert.deepEqual(
    host.runtimeExceptions.filter((error) =>
      error.includes("Extension context invalidated")
    ),
    [],
    "A stale content script kept running after the extension reloaded."
  );

  console.log(
    `Sini browser smoke passed for room ${roomCode}: invite-link sharing, separate profiles, real side panels, play, pause, seek, drift, chat, reactions, countdown, host-only enforcement, service-worker reconnect, clean extension reload, and leave.`
  );
} catch (error) {
  for (const client of [host, guest].filter(Boolean)) {
    if (client.player) {
      try {
        const playerState = await evaluate(
          client.player,
          `(() => {
            const video = document.querySelector("#player");
            return {
              paused: video?.paused,
              currentTime: video?.currentTime,
              readyState: video?.readyState,
              networkState: video?.networkState
            };
          })()`
        );
        console.error(`\n${client.label} player state:`, playerState);
      } catch {
        // The failed target may already be gone.
      }
    }
    if (client.sidepanel) {
      try {
        const panelState = await evaluate(
          client.sidepanel,
          `({
            connection: document.querySelector("#connectionPill span")?.textContent,
            sync: document.querySelector("#syncStatus")?.textContent,
            error: document.querySelector("#noticeText")?.textContent,
            controlMode: document.querySelector("#controlMode")?.value
          })`
        );
        console.error(`${client.label} panel state:`, panelState);
      } catch {
        // The failed target may already be gone.
      }
    }
    if (client.log.length) {
      console.error(
        `\n${client.label} Chrome log:\n${client.log.join("").slice(-4_000)}`
      );
    }
  }
  if (roomCode) {
    try {
      const response = await fetch(
        `${API_ORIGIN}/api/sini/rooms/${roomCode}/meta`
      );
      console.error("\nroom state:", await response.json());
    } catch {
      // Keep the original smoke failure when diagnostics are unavailable.
    }
  }
  throw error;
} finally {
  for (const client of [host, guest].filter(Boolean)) {
    client.player?.connection.close();
    client.sidepanel?.connection.close();
    client.browser?.close();
  }
  await Promise.all(chromeProcesses.map(stopChrome));
  await Promise.all(temporaryPaths.map(removeTemporaryPath));
}
