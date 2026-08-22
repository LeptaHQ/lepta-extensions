import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 15_000;

function chromeCandidates() {
  return [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
}

async function findChrome() {
  for (const candidate of chromeCandidates()) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Continue through known executable locations.
    }
  }
  throw new Error("Chrome was not found. Set CHROME_PATH to a Chrome executable.");
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function waitFor(check, description, timeout = TIMEOUT_MS) {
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
    await delay(75);
  }

  throw new Error(
    `Timed out waiting for ${description}${
      lastError ? `: ${lastError.message}` : ""
    }`
  );
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = null;
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) {
          return;
        }
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          pending.reject(new Error(message.error.message));
        } else {
          pending.resolve(message.result);
        }
        return;
      }

      for (const listener of this.listeners.get(message.method) ?? []) {
        listener(message.params);
      }
    });
    this.socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Chrome closed the DevTools connection."));
      }
      this.pending.clear();
    });

    await new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(
        () => rejectOpen(new Error("Timed out connecting to Chrome DevTools.")),
        TIMEOUT_MS
      );
      this.socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolveOpen();
        },
        { once: true }
      );
      this.socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          rejectOpen(new Error("Could not connect to Chrome DevTools."));
        },
        { once: true }
      );
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) ?? [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCommand(new Error(`Timed out running DevTools command ${method}.`));
      }, TIMEOUT_MS);
      this.pending.set(id, {
        resolve: resolveCommand,
        reject: rejectCommand,
        timer
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket?.close();
  }
}

async function startTestServer() {
  const html = `<!doctype html>
<meta charset="utf-8">
<title>Link Scrub smoke test</title>
<a id="static-link" href="/target?id=42&utm_source=smoke#details">Static tracked link</a>
<script>
  setTimeout(() => {
    const link = document.createElement("a");
    link.id = "dynamic-link";
    link.href = "/later?item=7&fbclid=smoke#done";
    link.textContent = "Dynamic tracked link";
    document.body.append(link);
  }, 25);
</script>`;
  const server = createServer((request, response) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store"
    });
    response.end(html);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  return {
    server,
    url: `http://127.0.0.1:${address.port}/start?keep=1&utm_source=smoke#section`
  };
}

async function stopChrome(child, exited) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  child.kill("SIGTERM");
  if (
    (await Promise.race([
      exited.then(() => true),
      delay(3_000).then(() => false)
    ])) === false
  ) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text ?? "Page evaluation failed.");
  }
  return result.result.value;
}

async function run() {
  const chromePath = await findChrome();
  const profile = await mkdtemp(join(tmpdir(), "link-scrub-smoke-"));
  const { server, url } = await startTestServer();
  const stderr = [];
  let chrome;
  let chromeExited;
  let browserClient;
  let pageClient;

  try {
    chrome = spawn(
      chromePath,
      [
        "--headless=new",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions-except=" + ROOT,
        "--disable-gpu",
        "--disable-sync",
        "--metrics-recording-only",
        "--no-default-browser-check",
        "--no-first-run",
        "--remote-allow-origins=*",
        "--remote-debugging-port=0",
        "--safebrowsing-disable-auto-update",
        "--user-data-dir=" + profile,
        "--load-extension=" + ROOT,
        "about:blank"
      ],
      {
        stdio: ["ignore", "ignore", "pipe"]
      }
    );
    chromeExited = new Promise((resolveExit) => {
      chrome.once("exit", resolveExit);
    });
    chrome.stderr.setEncoding("utf8");
    chrome.stderr.on("data", (chunk) => {
      stderr.push(chunk);
      if (stderr.join("").length > 20_000) {
        stderr.shift();
      }
    });

    const devTools = await waitFor(async () => {
      if (chrome.exitCode !== null || chrome.signalCode !== null) {
        throw new Error(
          `Chrome exited with ${
            chrome.signalCode ?? `code ${chrome.exitCode}`
          }.`
        );
      }
      try {
        const contents = await readFile(join(profile, "DevToolsActivePort"), "utf8");
        const [port, browserPath] = contents.trim().split(/\r?\n/u);
        return port && browserPath ? { port: Number(port), browserPath } : null;
      } catch {
        return null;
      }
    }, "Chrome DevTools");

    browserClient = new CdpClient(
      `ws://127.0.0.1:${devTools.port}${devTools.browserPath}`
    );
    await browserClient.connect();

    const targets = await waitFor(async () => {
      const result = await browserClient.send("Target.getTargets");
      const serviceWorker = result.targetInfos.find(
        (target) =>
          target.type === "service_worker" &&
          /^chrome-extension:\/\/[^/]+\/background\.js$/u.test(target.url)
      );
      const page = result.targetInfos.find((target) => target.type === "page");
      return serviceWorker && page ? { serviceWorker, page } : null;
    }, "the unpacked Link Scrub extension");
    const extensionId = new URL(targets.serviceWorker.url).hostname;

    const targetList = await fetch(
      `http://127.0.0.1:${devTools.port}/json/list`
    ).then((response) => response.json());
    const pageTarget = targetList.find(
      (target) => target.id === targets.page.targetId
    );
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Chrome did not expose the smoke-test page target.");
    }

    pageClient = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await pageClient.connect();
    const requestedUrls = [];
    const runtimeMessages = [];
    pageClient.on("Network.requestWillBeSent", ({ request }) => {
      requestedUrls.push(request.url);
    });
    pageClient.on("Runtime.consoleAPICalled", ({ args, type }) => {
      runtimeMessages.push(
        `${type}: ${args
          .map((argument) => argument.value ?? argument.description ?? "")
          .join(" ")}`
      );
    });
    pageClient.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
      runtimeMessages.push(
        `exception: ${
          exceptionDetails.exception?.description ??
          exceptionDetails.text ??
          "Unknown exception"
        }`
      );
    });
    await Promise.all([
      pageClient.send("Network.enable"),
      pageClient.send("Page.enable"),
      pageClient.send("Runtime.enable")
    ]);
    await pageClient.send("Page.navigate", { url });

    let latestObserved;
    let observed;
    try {
      observed = await waitFor(async () => {
        latestObserved = await evaluate(
          pageClient,
          `({
            href: location.href,
            staticHref: document.querySelector("#static-link")?.getAttribute("href"),
            dynamicHref: document.querySelector("#dynamic-link")?.getAttribute("href")
          })`
        );
        return latestObserved.href.endsWith("/start?keep=1#section") &&
          latestObserved.staticHref === "/target?id=42#details" &&
          latestObserved.dynamicHref === "/later?item=7#done"
          ? latestObserved
          : null;
      }, "tracked page and link cleanup");
    } catch (error) {
      throw new Error(
        `${error.message}\nLast page state: ${JSON.stringify(
          latestObserved
        )}\nExtension requests: ${JSON.stringify(
          requestedUrls.filter((requestUrl) =>
            requestUrl.startsWith("chrome-extension://")
          )
        )}\nRuntime messages: ${runtimeMessages.join("\n") || "none"}`
      );
    }

    const resourceProbe = await evaluate(
      pageClient,
      `(async () => {
        const paths = ["lib/core.js", "lib/core-runtime.js", "lib/state-runtime.js"];
        return Promise.all(paths.map(async (path) => {
          try {
            const response = await fetch("chrome-extension://${extensionId}/" + path);
            return { path, loaded: response.ok, status: response.status };
          } catch (error) {
            return { path, loaded: false, error: String(error) };
          }
        }));
      })()`
    );
    const exposedResource = resourceProbe.find((result) => result.loaded);
    if (exposedResource) {
      throw new Error(
        `Predictable extension resource remained accessible: ${exposedResource.path}`
      );
    }

    console.log(`Chrome: ${chromePath}`);
    console.log(`Unpacked extension ID: ${extensionId}`);
    console.log(`Clean page URL: ${observed.href}`);
    console.log(`Clean static link: ${observed.staticHref}`);
    console.log(`Clean dynamic link: ${observed.dynamicHref}`);
    console.log("Predictable extension resource URLs: blocked");
    console.log("Link Scrub unpacked Chrome smoke test passed");
  } catch (error) {
    const chromeOutput = stderr.join("").trim();
    if (chromeOutput) {
      console.error(chromeOutput);
    }
    throw error;
  } finally {
    pageClient?.close();
    browserClient?.close();
    await stopChrome(chrome, chromeExited);
    await new Promise((resolveClose) => server.close(resolveClose));
    await rm(profile, { recursive: true, force: true });
  }
}

await run();
