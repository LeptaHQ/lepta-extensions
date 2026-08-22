import assert from "node:assert/strict";
import test from "node:test";

import {
  DAY_MS,
  createSite,
  findSiteForUrl,
  getSiteDurationLabel,
  getSiteShortDurationLabel,
  getSiteMessage,
  isBlockableUrl,
  isPaused,
  isSiteBlocking,
  isSiteExpired,
  normalizeDomain,
  normalizeBlockDurationDays,
  renewSiteBlock,
  sanitizeState,
  siteMatchesHostname
} from "../lib/core.js";

test("normalizes domains from plain domains and full URLs", () => {
  assert.equal(normalizeDomain("  WWW.YouTube.com/watch?v=1 "), "youtube.com");
  assert.equal(normalizeDomain("https://news.example.co.uk/story"), "news.example.co.uk");
});

test("rejects empty and unsupported URLs", () => {
  assert.throws(() => normalizeDomain(""), /Enter a website/);
  assert.throws(() => normalizeDomain("chrome://settings"), /Only http and https/);
  assert.equal(isBlockableUrl("https://example.com"), true);
  assert.equal(isBlockableUrl("chrome://settings"), false);
});

test("matches a site and all of its subdomains", () => {
  assert.equal(siteMatchesHostname("example.com", "example.com"), true);
  assert.equal(siteMatchesHostname("example.com", "app.example.com"), true);
  assert.equal(siteMatchesHostname("example.com", "notexample.com"), false);
});

test("chooses the most specific site message for nested domains", () => {
  const sites = [
    { id: "parent", domain: "example.com" },
    { id: "child", domain: "mail.example.com" }
  ];
  assert.equal(findSiteForUrl(sites, "https://mail.example.com/inbox").id, "child");
});

test("resolves presets and requires a real custom message", () => {
  assert.match(getSiteMessage({ messageId: "future" }), /Future you/);
  assert.equal(
    getSiteMessage({ messageId: "custom", customMessage: "  Go finish the draft.  " }),
    "Go finish the draft."
  );
  assert.match(getSiteMessage({ messageId: "custom", customMessage: "" }), /Nope/);
});

test("sanitizes persisted state and removes exact duplicates", () => {
  const state = sanitizeState({
    sites: [
      {
        id: "one",
        domain: "www.example.com",
        enabled: true,
        messageId: "blunt",
        customMessage: ""
      },
      {
        id: "two",
        domain: "example.com",
        enabled: false,
        messageId: "future",
        customMessage: ""
      },
      { id: "bad", domain: "", enabled: true }
    ],
    pausedUntil: 42
  });

  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].domain, "example.com");
  assert.equal(state.sites[0].blockUntil, null);
  assert.equal(state.pausedUntil, 42);
});

test("creates valid site records and detects active pauses", () => {
  const site = createSite({
    domain: "https://www.example.com/path",
    messageId: "blunt",
    now: 100
  });

  assert.equal(site.domain, "example.com");
  assert.equal(site.createdAt, 100);
  assert.equal(site.blockDurationDays, null);
  assert.equal(site.blockUntil, null);
  assert.equal(isPaused({ pausedUntil: 101 }, 100), true);
  assert.equal(isPaused({ pausedUntil: 100 }, 100), false);
});

test("expires and renews fixed-day site blocks", () => {
  const site = createSite({
    domain: "example.com",
    blockDurationDays: 7,
    now: 1_000
  });

  assert.equal(site.blockDurationDays, 7);
  assert.equal(site.blockUntil, 1_000 + 7 * DAY_MS);
  assert.equal(isSiteBlocking(site, 1_000 + 6 * DAY_MS), true);
  assert.equal(isSiteExpired(site, 1_000 + 7 * DAY_MS), true);
  assert.equal(isSiteBlocking(site, 1_000 + 7 * DAY_MS), false);
  assert.match(getSiteDurationLabel(site, 1_000), /^7 days left/);
  assert.equal(
    getSiteShortDurationLabel(site, 1_000 + 7 * DAY_MS),
    "Expired"
  );

  renewSiteBlock(site, 5_000);
  assert.equal(site.blockUntil, 5_000 + 7 * DAY_MS);
  assert.equal(isSiteBlocking(site, 5_000), true);
});

test("validates the number of block days", () => {
  assert.equal(normalizeBlockDurationDays("30"), 30);
  assert.equal(normalizeBlockDurationDays(""), null);
  assert.throws(() => normalizeBlockDurationDays(0), /between 1 and 3650/);
  assert.throws(() => normalizeBlockDurationDays(1.5), /between 1 and 3650/);
});
