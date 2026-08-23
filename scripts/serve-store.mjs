import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_CONFIG = {
  "touch-grass": {
    localPath: resolve(REPOSITORY_ROOT, "extensions", "touch-grass"),
    chromeWebStoreUrl: process.env.TOUCH_GRASS_STORE_URL ?? null,
    downloadUrl: "/store/downloads/touch-grass.zip"
  },
  sini: {
    localPath: resolve(REPOSITORY_ROOT, "extensions", "sini"),
    chromeWebStoreUrl: process.env.SINI_STORE_URL ?? null,
    downloadUrl: "/store/downloads/sini.zip"
  }
};
const PORT = Number(process.env.PORT ?? 4173);
const PUBLIC_DOMAIN = "extensions.lepta.app";

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

for (const { localPath } of Object.values(EXTENSION_CONFIG)) {
  if (!localPath.startsWith(`${REPOSITORY_ROOT}${sep}`)) {
    throw new Error("Resolved extension path escaped the repository root.");
  }
}

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".zip": "application/zip"
};

function setSecurityHeaders(response, allowSameOriginFrames = false) {
  response.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors ${
      allowSameOriginFrames ? "'self'" : "'none'"
    }`
  );
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader(
    "X-Frame-Options",
    allowSameOriginFrames ? "SAMEORIGIN" : "DENY"
  );
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  response.end(body);
}

function parseByteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(value ?? ""));
  if (!match || (!match[1] && !match[2])) {
    return null;
  }

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  ) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

async function serveFile(request, response, pathname) {
  const requestedPath = pathname.endsWith("/")
    ? `${pathname}index.html`
    : pathname;
  const filePath = resolve(REPOSITORY_ROOT, `.${requestedPath}`);
  const insideRoot =
    filePath === REPOSITORY_ROOT ||
    filePath.startsWith(`${REPOSITORY_ROOT}${sep}`);

  if (!insideRoot) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  try {
    const fileStats = await stat(filePath);
    if (!fileStats.isFile()) {
      sendJson(response, 404, { error: "Not found" });
      return;
    }

    const extension = extname(filePath);
    const contentType = MIME_TYPES[extension] ?? "application/octet-stream";
    if (extension === ".mp4" && request.headers.range) {
      const range = parseByteRange(request.headers.range, fileStats.size);
      if (!range) {
        response.writeHead(416, {
          "Content-Range": `bytes */${fileStats.size}`
        });
        response.end();
        return;
      }
      response.writeHead(206, {
        "Accept-Ranges": "bytes",
        "Content-Type": contentType,
        "Content-Length": range.end - range.start + 1,
        "Content-Range": `bytes ${range.start}-${range.end}/${fileStats.size}`,
        "Cache-Control": "no-store"
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      createReadStream(filePath, range)
        .on("error", (error) => {
          console.error(`Could not read ${filePath}.`, error);
          response.destroy(error);
        })
        .pipe(response);
      return;
    }

    response.writeHead(200, {
      ...(extension === ".mp4" ? { "Accept-Ranges": "bytes" } : {}),
      "Content-Type": contentType,
      "Content-Length": fileStats.size,
      "Cache-Control": "no-store"
    });

    if (request.method === "HEAD") {
      response.end();
      return;
    }

    createReadStream(filePath)
      .on("error", (error) => {
        console.error(`Could not read ${filePath}.`, error);
        response.destroy(error);
      })
      .pipe(response);
  } catch (error) {
    if (error.code === "ENOENT") {
      sendJson(response, 404, { error: "Not found" });
      return;
    }

    console.error(`Could not serve ${filePath}.`, error);
    sendJson(response, 500, { error: "Internal server error" });
  }
}

const server = createServer(async (request, response) => {
  setSecurityHeaders(response, request.url?.startsWith("/extensions/"));

  if (!["GET", "HEAD"].includes(request.method)) {
    response.setHeader("Allow", "GET, HEAD");
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }

  let url;
  try {
    url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
  } catch {
    sendJson(response, 400, { error: "Invalid request URL" });
    return;
  }

  if (url.pathname === "/") {
    response.writeHead(302, { Location: "/store/" });
    response.end();
    return;
  }

  if (url.pathname === "/api/store-config") {
    sendJson(response, 200, {
      publicDomain: PUBLIC_DOMAIN,
      extensions: EXTENSION_CONFIG
    });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendJson(response, 400, { error: "Invalid URL encoding" });
    return;
  }

  await serveFile(request, response, pathname);
});

server.on("error", (error) => {
  console.error("Lepta Extensions could not start.", error);
  process.exitCode = 1;
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Lepta Extensions: http://localhost:${PORT}`);
  console.log(`Production domain: https://${PUBLIC_DOMAIN}`);
});

function shutdown() {
  server.close((error) => {
    if (error) {
      console.error("Lepta Extensions could not stop cleanly.", error);
      process.exitCode = 1;
    }
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
