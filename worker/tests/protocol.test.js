import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_MESSAGE_BYTES,
  cleanText,
  consumeRateLimit,
  createRateLimiter,
  createRoomCode,
  identifyPlatform,
  isRoomCode,
  normalizeRoomCode,
  parseClientMessage,
  publicRoom,
  sanitizeChatMessage,
  sanitizeClientId,
  sanitizeDisplayName,
  sanitizeMedia,
  sanitizePlayback
} from "../lib/protocol.js";

test("creates and normalizes unambiguous eight-character room codes", () => {
  const code = createRoomCode(Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(code, "ABCDEFGH");
  assert.equal(normalizeRoomCode("ab-cd efgh!"), "ABCDEFGH");
  assert.equal(isRoomCode(code), true);
  assert.equal(isRoomCode("ABCD10IO"), false);
});

test("sanitizes participant and chat text", () => {
  assert.equal(sanitizeDisplayName("  Ada\n Lovelace  "), "Ada Lovelace");
  assert.equal(sanitizeDisplayName(""), "Guest");
  assert.equal(sanitizeChatMessage(" hello\u0000 there "), "hello there");
  assert.equal(cleanText("a   b", 3), "a b");
});

test("accepts only supported watch-service media URLs", () => {
  for (const [url, platform] of [
    ["https://www.youtube.com/watch?v=abc", "YouTube"],
    ["https://www.netflix.com/watch/123", "Netflix"],
    ["https://www.disneyplus.com/play/abc", "Disney+"],
    ["https://www.primevideo.com/detail/abc", "Prime Video"],
    ["https://www.amazon.com/gp/video/detail/B012345", "Prime Video"],
    ["https://www.hulu.com/watch/abc", "Hulu"],
    ["https://play.max.com/video/watch/abc", "Max / HBO"],
    ["https://play.hbomax.com/page/urn:hbo:page:abc", "Max / HBO"]
  ]) {
    assert.equal(identifyPlatform(url), platform);
    assert.equal(sanitizeMedia({ url, title: " Movie " }).platform, platform);
  }

  assert.equal(sanitizeMedia({ url: "https://example.com/watch", title: "No" }), null);
  assert.equal(sanitizeMedia({ url: "javascript:alert(1)", title: "No" }), null);
  assert.equal(
    sanitizeMedia({ url: "http://127.0.0.1:4180/watch", title: "Fixture" }),
    null
  );
  assert.equal(
    sanitizeMedia(
      { url: "http://127.0.0.1:4180/watch", title: "Fixture" },
      true
    ).platform,
    "Sini Test Player"
  );
});

test("bounds playback values and rejects missing payloads", () => {
  assert.deepEqual(
    sanitizePlayback({
      position: 42.5,
      paused: false,
      rate: 1.25,
      buffering: true,
      ad: false
    }),
    {
      position: 42.5,
      paused: false,
      rate: 1.25,
      buffering: true,
      ad: false
    }
  );
  assert.equal(sanitizePlayback(null), null);
  assert.equal(sanitizePlayback({ position: -1 }).position, 0);
});

test("parses only bounded object messages", () => {
  assert.deepEqual(parseClientMessage('{"type":"chat"}'), { type: "chat" });
  assert.equal(parseClientMessage("[]"), null);
  assert.equal(parseClientMessage("{"), null);
  assert.equal(
    parseClientMessage(JSON.stringify({ value: "x".repeat(MAX_MESSAGE_BYTES) })),
    null
  );
});

test("validates stable client identifiers", () => {
  assert.equal(sanitizeClientId("client_1234"), "client_1234");
  assert.equal(sanitizeClientId("short"), null);
  assert.equal(sanitizeClientId("bad id value"), null);
});

test("enforces independent ten-second rate buckets", () => {
  const limiter = createRateLimiter(1_000);
  assert.equal(consumeRateLimit(limiter, "chat", 2, 1_001), true);
  assert.equal(consumeRateLimit(limiter, "chat", 2, 1_002), true);
  assert.equal(consumeRateLimit(limiter, "chat", 2, 1_003), false);
  assert.equal(consumeRateLimit(limiter, "reaction", 1, 1_004), true);
  assert.equal(consumeRateLimit(limiter, "chat", 2, 11_001), true);
});

test("falls back to everyone controls while the host is absent", () => {
  const room = {
    code: "ABCDEFGH",
    createdAt: 1,
    expiresAt: 2,
    controlMode: "host",
    media: null,
    playback: null,
    revision: 0
  };
  assert.equal(publicRoom(room, true).controlMode, "host");
  assert.equal(publicRoom(room, false).controlMode, "everyone");
  assert.equal(publicRoom(room, false).preferredControlMode, "host");
});
