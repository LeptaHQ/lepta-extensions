import assert from "node:assert/strict";
import test from "node:test";
import {
  buildInviteUrl,
  buildWebSocketUrl,
  estimateClockOffset,
  expectedPosition,
  isRoomCode,
  mediaKey,
  normalizeMediaUrl,
  normalizeRoomCode,
  platformForUrl,
  reconcilePlayback,
  sameMedia,
  sanitizeApiOrigin,
  selectPrimaryVideo
} from "../lib/core.js";

test("recognizes supported watch routes without matching browsing pages", () => {
  assert.equal(
    platformForUrl("https://www.youtube.com/watch?v=abc").name,
    "YouTube"
  );
  assert.equal(platformForUrl("https://www.youtube.com/"), null);
  assert.equal(platformForUrl("https://www.netflix.com/watch/123").name, "Netflix");
  assert.equal(platformForUrl("https://www.disneyplus.com/play/abc").name, "Disney+");
  assert.equal(
    platformForUrl("https://www.primevideo.com/detail/abc").name,
    "Prime Video"
  );
  assert.equal(
    platformForUrl("https://www.amazon.com/gp/video/detail/B012345").name,
    "Prime Video"
  );
  assert.equal(platformForUrl("https://www.hulu.com/watch/abc").name, "Hulu");
  assert.equal(
    platformForUrl("https://play.max.com/video/watch/abc").name,
    "Max / HBO"
  );
  assert.equal(
    platformForUrl("https://play.hbomax.com/page/urn:hbo:page:abc").name,
    "Max / HBO"
  );
  assert.equal(platformForUrl("https://example.com/watch/123"), null);
  assert.equal(
    platformForUrl(
      "http://127.0.0.1:4180/scripts/fixtures/sini-player.html?siniFixture=1&id=demo"
    ).name,
    "Sini Test Player"
  );
});

test("uses stable media identities and removes only sharing noise", () => {
  const noisy =
    "https://www.youtube.com/watch?v=abc&utm_source=test&list=xyz#fragment";
  assert.equal(mediaKey(noisy), "youtube:abc");
  assert.equal(
    normalizeMediaUrl(noisy),
    "https://www.youtube.com/watch?v=abc&list=xyz"
  );
  assert.equal(
    sameMedia(noisy, "https://youtube.com/watch?v=abc&t=45"),
    true
  );
  assert.equal(
    sameMedia(noisy, "https://youtube.com/watch?v=def"),
    false
  );
  assert.equal(
    sameMedia(
      "https://www.amazon.com/gp/video/detail/B012345/ref=atv",
      "https://www.amazon.com/gp/video/detail/B012345"
    ),
    true
  );
});

test("normalizes unambiguous room codes and builds links", () => {
  assert.equal(normalizeRoomCode("ab-cd efgh"), "ABCDEFGH");
  assert.equal(isRoomCode("ABCDEFGH"), true);
  assert.equal(isRoomCode("ABCD10IO"), false);
  assert.equal(
    buildInviteUrl("https://extensions.lepta.app", "abcdefgh"),
    "https://extensions.lepta.app/join.html?room=ABCDEFGH"
  );
  assert.equal(
    buildWebSocketUrl("http://127.0.0.1:8787", "abcdefgh"),
    "ws://127.0.0.1:8787/api/sini/rooms/ABCDEFGH/connect"
  );
});

test("allows only production and explicit local development API origins", () => {
  assert.equal(
    sanitizeApiOrigin("https://evil.example"),
    "https://extensions.lepta.app"
  );
  assert.equal(
    sanitizeApiOrigin("http://localhost:8787/path"),
    "http://localhost:8787"
  );
});

test("projects playing position from the authoritative server clock", () => {
  assert.equal(
    expectedPosition(
      {
        position: 10,
        paused: false,
        rate: 1,
        serverTime: 1_000
      },
      2_000,
      100
    ),
    11.1
  );
  assert.equal(
    expectedPosition({ position: 10, paused: true, serverTime: 1_000 }, 5_000),
    10
  );
});

test("holds during ads and buffering, then corrects meaningful drift", () => {
  assert.equal(
    reconcilePlayback(
      { position: 1, paused: false, rate: 1, ad: true },
      { position: 10, paused: false, rate: 1 },
      1_000
    ).kind,
    "hold"
  );

  const result = reconcilePlayback(
    { position: 3, paused: true, rate: 1 },
    {
      position: 10,
      paused: false,
      rate: 1.25,
      serverTime: 1_000
    },
    2_000
  );
  assert.equal(result.kind, "correct");
  assert.deepEqual(
    result.commands.map(({ type }) => type),
    ["rate", "seek", "play"]
  );
});

test("estimates server clock using the lowest-latency sample", () => {
  assert.equal(
    estimateClockOffset([
      { sentAt: 0, receivedAt: 100, serverTime: 80 },
      { sentAt: 200, receivedAt: 220, serverTime: 230 }
    ]),
    20
  );
});

test("selects the largest visible, ready, long-running video", () => {
  assert.equal(
    selectPrimaryVideo([
      { visible: false, width: 1920, height: 1080, duration: 2, readyState: 4 },
      { visible: true, width: 320, height: 180, duration: 600, readyState: 4 },
      { visible: true, width: 100, height: 100, duration: 600, readyState: 4 }
    ]),
    1
  );
});
