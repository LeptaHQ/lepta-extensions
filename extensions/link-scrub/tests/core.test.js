import assert from "node:assert/strict";
import test from "node:test";

import {
  BUILT_IN_PARAMETER_NAMES,
  cleanUrl,
  hostnameMatchesExcluded,
  isBuiltInTrackingParameter,
  isUrlExcluded,
  normalizeHostname,
  normalizeParameterName
} from "../lib/core.js";

test("removes the complete conservative built-in parameter set", () => {
  const query = [
    "keep=1",
    "UTM_Source=newsletter",
    ...BUILT_IN_PARAMETER_NAMES.map((name, index) => `${name}=${index}`)
  ].join("&");
  const result = cleanUrl(`https://example.com/path?${query}#details`);

  assert.equal(result.url, "https://example.com/path?keep=1#details");
  assert.equal(result.removedCount, BUILT_IN_PARAMETER_NAMES.length + 1);
  assert.equal(result.removedParameters[0], "UTM_Source");
});

test("matches built-ins and custom names case-insensitively", () => {
  const result = cleanUrl(
    "https://example.com/?FbClId=one&Campaign_ID=two&keep=three",
    { customParameters: ["campaign_id"] }
  );

  assert.equal(result.url, "https://example.com/?keep=three");
  assert.deepEqual(result.removedParameters, ["FbClId", "Campaign_ID"]);
  assert.equal(isBuiltInTrackingParameter("UtM_Content"), true);
});

test("preserves retained query data, ordering, credentials, ports, and fragments", () => {
  const input =
    "https://user:pass@example.com:8443/a%2Fb?first=a%2Bb&utm_medium=email&second=two&gclid=x#part?utm_fake=1";
  const result = cleanUrl(input);

  assert.equal(
    result.url,
    "https://user:pass@example.com:8443/a%2Fb?first=a%2Bb&second=two#part?utm_fake=1"
  );
});

test("removes duplicates and percent-encoded tracking names", () => {
  const result = cleanUrl(
    "https://example.com/?u%74m_source=one&utm_source=two&id=3"
  );

  assert.equal(result.url, "https://example.com/?id=3");
  assert.deepEqual(result.removedParameters, ["utm_source", "utm_source"]);
});

test("cleans relative links without converting them to absolute URLs", () => {
  const result = cleanUrl("../story?gclid=one&id=42#comments", {
    baseUrl: "https://example.com/news/today"
  });

  assert.equal(result.url, "../story?id=42#comments");
  assert.equal(result.eligible, true);
});

test("keeps an explicit empty query for query-only relative links", () => {
  const result = cleanUrl("?utm_source=one#details", {
    baseUrl: "https://example.com/page?keep=1"
  });

  assert.equal(result.url, "?#details");
  assert.equal(
    new URL(result.url, "https://example.com/page?keep=1").href,
    "https://example.com/page?#details"
  );
});

test("recognizes query-only references after leading URL whitespace", () => {
  const result = cleanUrl(" \t?utm_source=one", {
    baseUrl: "https://example.com/page?keep=1"
  });

  assert.equal(result.url, "?");
  assert.equal(
    new URL(result.url, "https://example.com/page?keep=1").href,
    "https://example.com/page?"
  );
});

test("does not treat non-ASCII path characters as ignorable URL whitespace", () => {
  const result = cleanUrl("\u00a0?utm_source=one", {
    baseUrl: "https://example.com/page?keep=1"
  });

  assert.equal(result.url, "\u00a0");
  assert.equal(
    new URL(result.url, "https://example.com/page?keep=1").href,
    "https://example.com/%C2%A0"
  );
});

test("preserves path whitespace when removing the final query parameter", () => {
  const absolute = cleanUrl(
    "https://example.com/path ?utm_source=one"
  );
  assert.equal(absolute.url, "https://example.com/path%20");
  assert.equal(
    new URL(absolute.url).pathname,
    new URL(absolute.originalUrl).pathname
  );

  const relative = cleanUrl("next ?gclid=one", {
    baseUrl: "https://example.com/start"
  });
  assert.equal(relative.url, "next%20");
  assert.equal(
    new URL(relative.url, "https://example.com/start").pathname,
    new URL(relative.originalUrl, "https://example.com/start").pathname
  );
});

test("leaves non-http schemes, malformed URLs, and clean URLs byte-for-byte unchanged", () => {
  const values = [
    "mailto:person@example.com?utm_source=mail",
    "javascript:open('?gclid=x')",
    "tel:+15555550123?gclid=x",
    "blob:https://example.com/id?gclid=x",
    "data:text/plain,hello?gclid=x",
    "chrome-extension://abc/page.html?gclid=x",
    "not a url?gclid=x",
    "https://example.com/?useful=1"
  ];

  for (const value of values) {
    const result = cleanUrl(value);
    assert.equal(result.url, value);
    assert.equal(result.changed, false);
  }
});

test("normalizes custom parameter names and rejects unsafe separators", () => {
  assert.equal(normalizeParameterName("  Click_ID  "), "click_id");
  assert.throws(
    () => normalizeParameterName("click&id"),
    /cannot contain spaces or URL separators/
  );
  assert.throws(() => normalizeParameterName(" "), /Enter a tracking parameter/);
});

test("normalizes exclusions and matches their subdomains", () => {
  assert.equal(
    normalizeHostname("https://www.Example.COM:8443/path"),
    "example.com"
  );
  assert.equal(normalizeHostname("*.news.example.org"), "news.example.org");
  assert.equal(
    hostnameMatchesExcluded("cdn.news.example.org", ["news.example.org"]),
    true
  );
  assert.equal(
    hostnameMatchesExcluded("notexample.org", ["example.org"]),
    false
  );
  assert.equal(
    isUrlExcluded(
      "/path?gclid=x",
      ["example.com"],
      "https://shop.example.com/home"
    ),
    true
  );
});
