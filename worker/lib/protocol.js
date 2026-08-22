export const ROOM_CODE_LENGTH = 8;
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_LIFETIME_MS = 6 * 60 * 60 * 1000;
export const EMPTY_ROOM_GRACE_MS = 10 * 60 * 1000;
export const MAX_PARTICIPANTS = 30;
export const MAX_CHAT_MESSAGES = 80;
export const MAX_MESSAGE_BYTES = 8 * 1024;

const PLATFORM_HOSTS = Object.freeze([
  { platform: "YouTube", hosts: ["youtube.com", "youtu.be"] },
  { platform: "Netflix", hosts: ["netflix.com"] },
  { platform: "Disney+", hosts: ["disneyplus.com"] },
  {
    platform: "Prime Video",
    hosts: [
      "primevideo.com",
      "amazon.com",
      "amazon.ca",
      "amazon.co.uk",
      "amazon.com.au",
      "amazon.de",
      "amazon.es",
      "amazon.fr",
      "amazon.in",
      "amazon.it",
      "amazon.co.jp",
      "amazon.com.br",
      "amazon.com.mx"
    ]
  },
  { platform: "Hulu", hosts: ["hulu.com"] },
  { platform: "Max / HBO", hosts: ["max.com", "hbomax.com"] }
]);

function isHostOrSubdomain(hostname, expected) {
  return hostname === expected || hostname.endsWith(`.${expected}`);
}

export function normalizeRoomCode(value) {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, ROOM_CODE_LENGTH);
}

export function isRoomCode(value) {
  const code = normalizeRoomCode(value);
  return (
    code.length === ROOM_CODE_LENGTH &&
    [...code].every((character) => ROOM_CODE_ALPHABET.includes(character))
  );
}

export function createRoomCode(randomValues = null) {
  const bytes = randomValues ?? crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH));
  if (bytes.length < ROOM_CODE_LENGTH) {
    throw new Error("Room code entropy is too short.");
  }

  return [...bytes]
    .slice(0, ROOM_CODE_LENGTH)
    .map((value) => ROOM_CODE_ALPHABET[value % ROOM_CODE_ALPHABET.length])
    .join("");
}

export function cleanText(value, maximumLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maximumLength);
}

export function sanitizeDisplayName(value) {
  return cleanText(value, 24) || "Guest";
}

export function sanitizeChatMessage(value) {
  return cleanText(value, 400);
}

export function identifyPlatform(urlValue, allowLocalhost = false) {
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }

  if (!["https:", "http:"].includes(url.protocol)) {
    return null;
  }

  if (
    allowLocalhost &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname)
  ) {
    return "Sini Test Player";
  }

  return (
    PLATFORM_HOSTS.find(({ hosts }) =>
      hosts.some((host) => isHostOrSubdomain(url.hostname, host))
    )?.platform ?? null
  );
}

export function sanitizeMedia(value, allowLocalhost = false) {
  if (!value || typeof value !== "object") {
    return null;
  }

  let url;
  try {
    url = new URL(String(value.url ?? ""));
  } catch {
    return null;
  }

  const platform = identifyPlatform(url, allowLocalhost);
  if (!platform || url.href.length > 2_048) {
    return null;
  }

  url.hash = "";
  return {
    url: url.href,
    title: cleanText(value.title, 120) || `${platform} watch party`,
    platform
  };
}

function finiteNumber(value, minimum, maximum, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum && number <= maximum
    ? number
    : fallback;
}

export function sanitizePlayback(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  return {
    position: finiteNumber(value.position, 0, 24 * 60 * 60, 0),
    paused: value.paused !== false,
    rate: finiteNumber(value.rate, 0.25, 4, 1),
    buffering: value.buffering === true,
    ad: value.ad === true
  };
}

export function parseClientMessage(raw) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).byteLength > MAX_MESSAGE_BYTES) {
    return null;
  }

  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

export function sanitizeClientId(value) {
  const clientId = cleanText(value, 64);
  return /^[a-zA-Z0-9_-]{8,64}$/.test(clientId) ? clientId : null;
}

export function createRateLimiter(now = Date.now()) {
  return {
    startedAt: now,
    counts: Object.create(null)
  };
}

export function consumeRateLimit(limiter, category, limit, now = Date.now()) {
  if (now - limiter.startedAt >= 10_000) {
    limiter.startedAt = now;
    limiter.counts = Object.create(null);
  }

  const next = (limiter.counts[category] ?? 0) + 1;
  limiter.counts[category] = next;
  return next <= limit;
}

export function publicRoom(room, hostPresent) {
  return {
    code: room.code,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    controlMode: hostPresent ? room.controlMode : "everyone",
    preferredControlMode: room.controlMode,
    hostPresent,
    media: room.media,
    playback: room.playback,
    revision: room.revision
  };
}
