(function initializeLinkScrubCore(root) {
"use strict";

const BUILT_IN_PARAMETER_NAMES = Object.freeze([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "ttclid",
  "twclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "vero_conv",
  "vero_id",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "oly_anon_id",
  "oly_enc_id",
  "rb_clickid",
  "s_cid"
]);

const MAX_CUSTOM_PARAMETERS = 100;
const MAX_PARAMETER_NAME_LENGTH = 80;
const MAX_EXCLUDED_HOSTNAMES = 200;

const BUILT_IN_PARAMETER_SET = new Set(BUILT_IN_PARAMETER_NAMES);
const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

function unchangedResult(rawUrl, eligible, reason) {
  return {
    originalUrl: rawUrl,
    url: rawUrl,
    changed: false,
    eligible,
    reason,
    removedParameters: [],
    removedCount: 0
  };
}

function decodeParameterName(rawName) {
  try {
    return decodeURIComponent(rawName.replace(/\+/g, " "));
  } catch {
    return rawName;
  }
}

function parseUrl(rawUrl, baseUrl) {
  try {
    return baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    return null;
  }
}

function isOnlyLeadingUrlWhitespace(value) {
  return /^[\u0000-\u0020]*$/u.test(value);
}

function stabilizeTerminalPath(value) {
  return value.replace(/[\u0000-\u0020]+$/u, (characters) =>
    [...characters]
      .filter((character) => !["\t", "\n", "\r"].includes(character))
      .map((character) => encodeURIComponent(character))
      .join("")
  );
}

function normalizeParameterName(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Enter a tracking parameter name.");
  }

  const name = value.trim().toLowerCase();
  if (name.length > MAX_PARAMETER_NAME_LENGTH) {
    throw new Error(
      `Parameter names must be ${MAX_PARAMETER_NAME_LENGTH} characters or fewer.`
    );
  }
  if (/[\s&=;?#]/u.test(name) || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error("Parameter names cannot contain spaces or URL separators.");
  }

  return name;
}

function isBuiltInTrackingParameter(value) {
  if (typeof value !== "string") {
    return false;
  }

  const name = value.toLowerCase();
  return name.startsWith("utm_") || BUILT_IN_PARAMETER_SET.has(name);
}

function createTrackingParameterMatcher(customParameters = []) {
  const customNames = new Set();

  for (const value of Array.isArray(customParameters) ? customParameters : []) {
    try {
      customNames.add(normalizeParameterName(value));
    } catch {
      // A malformed custom entry cannot make an otherwise valid URL unsafe to clean.
    }
  }

  return (parameterName) => {
    const name = String(parameterName).toLowerCase();
    return isBuiltInTrackingParameter(name) || customNames.has(name);
  };
}

function cleanUrl(
  rawUrl,
  {
    customParameters = [],
    parameterMatcher,
    isHostnameExcluded,
    baseUrl
  } = {}
) {
  if (typeof rawUrl !== "string" || !rawUrl) {
    return unchangedResult(rawUrl, false, "invalid-url");
  }

  const parsed = parseUrl(rawUrl, baseUrl);
  if (!parsed) {
    return unchangedResult(rawUrl, false, "invalid-url");
  }
  if (!HTTP_PROTOCOLS.has(parsed.protocol)) {
    return unchangedResult(rawUrl, false, "unsupported-protocol");
  }
  if (
    typeof isHostnameExcluded === "function" &&
    isHostnameExcluded(parsed.hostname)
  ) {
    return unchangedResult(rawUrl, true, "excluded-hostname");
  }

  const fragmentIndex = rawUrl.indexOf("#");
  const queryEnd = fragmentIndex === -1 ? rawUrl.length : fragmentIndex;
  const queryIndex = rawUrl.indexOf("?");
  if (queryIndex === -1 || queryIndex > queryEnd) {
    return unchangedResult(rawUrl, true, "no-query");
  }

  const query = rawUrl.slice(queryIndex + 1, queryEnd);
  if (!query) {
    return unchangedResult(rawUrl, true, "empty-query");
  }

  const shouldRemove =
    typeof parameterMatcher === "function"
      ? parameterMatcher
      : createTrackingParameterMatcher(customParameters);
  const retainedSegments = [];
  const removedParameters = [];

  for (const segment of query.split("&")) {
    const separatorIndex = segment.indexOf("=");
    const rawName =
      separatorIndex === -1 ? segment : segment.slice(0, separatorIndex);
    const parameterName = decodeParameterName(rawName);

    if (parameterName && shouldRemove(parameterName)) {
      removedParameters.push(parameterName);
    } else {
      retainedSegments.push(segment);
    }
  }

  if (removedParameters.length === 0) {
    return unchangedResult(rawUrl, true, "no-tracking-parameters");
  }

  const prefix = rawUrl.slice(0, queryIndex);
  const suffix = fragmentIndex === -1 ? "" : rawUrl.slice(fragmentIndex);
  const hasRetainedQuery = retainedSegments.some((segment) => segment.length > 0);
  const cleanedUrl = hasRetainedQuery
    ? `${prefix}?${retainedSegments.join("&")}${suffix}`
    : isOnlyLeadingUrlWhitespace(prefix)
      ? `?${suffix}`
      : `${suffix ? prefix : stabilizeTerminalPath(prefix)}${suffix}`;

  return {
    originalUrl: rawUrl,
    url: cleanedUrl,
    changed: true,
    eligible: true,
    reason: "scrubbed",
    removedParameters,
    removedCount: removedParameters.length
  };
}

function normalizeHostname(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Enter a hostname to exclude.");
  }

  let input = value.trim().toLowerCase();
  if (input.startsWith("*.")) {
    input = input.slice(2);
  }

  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input
    : `https://${input}`;
  const parsed = parseUrl(candidate);

  if (!parsed || !HTTP_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    throw new Error("Enter a valid http or https hostname.");
  }

  let hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname.startsWith("www.")) {
    hostname = hostname.slice(4);
  }
  if (!hostname || hostname.length > 253 || hostname.includes("..")) {
    throw new Error("Enter a valid hostname.");
  }

  return hostname;
}

function createHostnameExclusionMatcher(excludedHostnames = []) {
  const exclusions = new Set();
  for (const value of Array.isArray(excludedHostnames)
    ? excludedHostnames
    : []) {
    try {
      const hostname = normalizeHostname(value);
      exclusions.add(hostname);
    } catch {
      // Invalid persisted exclusions are ignored without affecting valid rules.
    }
  }

  return (hostname) => {
    if (typeof hostname !== "string" || !hostname) {
      return false;
    }

    const normalizedHostname = hostname.toLowerCase().replace(/\.$/, "");
    let candidate = normalizedHostname;
    while (candidate) {
      if (exclusions.has(candidate)) {
        return true;
      }
      const separatorIndex = candidate.indexOf(".");
      if (separatorIndex === -1) {
        return false;
      }
      candidate = candidate.slice(separatorIndex + 1);
    }
    return false;
  };
}

function hostnameMatchesExcluded(hostname, excludedHostnames = []) {
  return createHostnameExclusionMatcher(excludedHostnames)(hostname);
}

function isUrlExcluded(rawUrl, excludedHostnames = [], baseUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }

  const parsed = parseUrl(rawUrl, baseUrl);
  if (!parsed) {
    return false;
  }

  const matcher =
    typeof excludedHostnames === "function"
      ? excludedHostnames
      : createHostnameExclusionMatcher(excludedHostnames);
  return matcher(parsed.hostname);
}

root.LinkScrubCore = Object.freeze({
  BUILT_IN_PARAMETER_NAMES,
  MAX_CUSTOM_PARAMETERS,
  MAX_PARAMETER_NAME_LENGTH,
  MAX_EXCLUDED_HOSTNAMES,
  cleanUrl,
  createHostnameExclusionMatcher,
  createTrackingParameterMatcher,
  hostnameMatchesExcluded,
  isBuiltInTrackingParameter,
  isUrlExcluded,
  normalizeHostname,
  normalizeParameterName
});
})(globalThis);
