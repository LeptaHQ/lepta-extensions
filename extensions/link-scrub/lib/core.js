import "./core-runtime.js";

if (!globalThis.LinkScrubCore) {
  throw new Error("Link Scrub core failed to initialize.");
}

export const {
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
} = globalThis.LinkScrubCore;
