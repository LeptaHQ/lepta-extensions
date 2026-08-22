import assert from "node:assert/strict";
import test from "node:test";

import {
  SITE_DEFINITIONS,
  countEnabledFeatures,
  createDefaultState,
  getPageContext,
  getSiteForUrl,
  isPrimarySurfaceHidden,
  sanitizeState
} from "../lib/config.js";

test("recognizes every supported site and its subdomains", () => {
  assert.equal(getSiteForUrl("https://www.youtube.com/watch?v=1").id, "youtube");
  assert.equal(getSiteForUrl("https://mobile.x.com/home").id, "x");
  assert.equal(getSiteForUrl("https://www.instagram.com/reels/").id, "instagram");
  assert.equal(getSiteForUrl("https://old.reddit.com/r/test/").id, "reddit");
  assert.equal(getSiteForUrl("https://example.com"), null);
});

test("classifies single-page app routes", () => {
  assert.equal(getPageContext("youtube", "https://youtube.com/"), "home");
  assert.equal(
    getPageContext("youtube", "https://youtube.com/shorts/abc"),
    "shorts"
  );
  assert.equal(getPageContext("x", "https://x.com/explore"), "explore");
  assert.equal(
    getPageContext("instagram", "https://instagram.com/reels/"),
    "reels"
  );
  assert.equal(
    getPageContext(
      "instagram",
      "https://instagram.com/explore/search/keyword/?q=focus"
    ),
    "search"
  );
  assert.equal(
    getPageContext("reddit", "https://reddit.com/r/all/"),
    "popular"
  );
  assert.equal(
    getPageContext("reddit", "https://reddit.com/r/test/comments/abc/post"),
    "post"
  );
  assert.equal(
    getPageContext("reddit", "https://reddit.com/r/javascript/top/"),
    "feed"
  );
  assert.equal(
    getPageContext("reddit", "https://reddit.com/r/javascript/search/?q=css"),
    "other"
  );
});

test("sanitizes partial settings without losing new feature defaults", () => {
  const state = sanitizeState({
    enabled: false,
    sites: {
      youtube: {
        enabled: true,
        features: {
          shorts: false,
          unknown: true
        }
      }
    }
  });

  assert.equal(state.enabled, false);
  assert.equal(state.sites.youtube.features.shorts, false);
  assert.equal(state.sites.youtube.features["home-feed"], true);
  assert.equal(state.sites.x.enabled, true);
  assert.equal(state.sites.youtube.features.unknown, undefined);
});

test("detects primary feed surfaces that should show a quiet notice", () => {
  const state = createDefaultState();
  assert.equal(
    isPrimarySurfaceHidden("youtube", "home", state.sites.youtube),
    true
  );
  assert.equal(
    isPrimarySurfaceHidden("x", "explore", state.sites.x),
    false
  );
  assert.equal(
    isPrimarySurfaceHidden("reddit", "post", state.sites.reddit),
    false
  );
});

test("counts enabled features only for enabled sites", () => {
  const state = createDefaultState();
  const allFeatures = SITE_DEFINITIONS.reduce(
    (total, site) =>
      total + site.features.filter((feature) => feature.defaultEnabled).length,
    0
  );
  assert.equal(countEnabledFeatures(state), allFeatures);

  state.sites.youtube.enabled = false;
  const youtubeDefaults = SITE_DEFINITIONS.find(
    (site) => site.id === "youtube"
  ).features.filter((feature) => feature.defaultEnabled).length;
  assert.equal(countEnabledFeatures(state), allFeatures - youtubeDefaults);
});
