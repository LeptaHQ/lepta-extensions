export const STATE_KEY = "restState";
export const STATE_VERSION = 2;
export const MAX_SITES = 500;
export const MAX_MESSAGE_LENGTH = 180;
export const MAX_BLOCK_DAYS = 3650;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PRESET_ID = "attention";

export const MESSAGE_PRESETS = Object.freeze([
  {
    id: "attention",
    label: "Choose your attention",
    message: "Nope. This page can wait. You chose your attention on purpose."
  },
  {
    id: "future",
    label: "A note from future you",
    message: "Future you asked for this boundary. Keep going."
  },
  {
    id: "breathe",
    label: "Take a breath",
    message: "Pause. Unclench your jaw. Take one slow breath, then choose what comes next."
  },
  {
    id: "gentle",
    label: "Gentle redirect",
    message: "Nothing is wrong. You just do not need to be here right now."
  },
  {
    id: "blunt",
    label: "Short and blunt",
    message: "Not today."
  },
  {
    id: "custom",
    label: "Write my own",
    message: ""
  }
]);

const PRESET_IDS = new Set(MESSAGE_PRESETS.map((preset) => preset.id));

export function normalizeDomain(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    throw new Error("Enter a website to block.");
  }

  const input = rawInput.trim();
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input
    : `https://${input}`;

  let parsed;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error("That does not look like a valid website.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https websites can be blocked.");
  }

  let domain = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (domain.startsWith("www.")) {
    domain = domain.slice(4);
  }

  if (!domain || domain.length > 253 || domain.includes("..")) {
    throw new Error("That does not look like a valid website.");
  }

  return domain;
}

export function isBlockableUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }

  try {
    const url = new URL(rawUrl);
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function siteMatchesHostname(siteDomain, hostname) {
  if (!siteDomain || !hostname) {
    return false;
  }

  const normalizedSite = siteDomain.toLowerCase();
  const normalizedHost = hostname.toLowerCase().replace(/^www\./, "");
  return normalizedHost === normalizedSite || normalizedHost.endsWith(`.${normalizedSite}`);
}

export function findSiteForUrl(sites, rawUrl) {
  if (!isBlockableUrl(rawUrl)) {
    return null;
  }

  const hostname = new URL(rawUrl).hostname;
  return (
    sites
      .filter((site) => siteMatchesHostname(site.domain, hostname))
      .sort((left, right) => right.domain.length - left.domain.length)[0] ?? null
  );
}

export function getSiteMessage(site) {
  if (site?.messageId === "custom" && site.customMessage?.trim()) {
    return site.customMessage.trim().slice(0, MAX_MESSAGE_LENGTH);
  }

  const preset =
    MESSAGE_PRESETS.find(
      (candidate) => candidate.id === site?.messageId && candidate.id !== "custom"
    ) ??
    MESSAGE_PRESETS.find((candidate) => candidate.id === DEFAULT_PRESET_ID);

  return preset.message;
}

export function normalizeBlockDurationDays(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_BLOCK_DAYS) {
    throw new Error(`Choose a duration between 1 and ${MAX_BLOCK_DAYS} days.`);
  }

  return days;
}

export function setSiteBlockDuration(site, durationDays, now = Date.now()) {
  const normalizedDays = normalizeBlockDurationDays(durationDays);
  site.blockDurationDays = normalizedDays;
  site.blockUntil = normalizedDays === null ? null : now + normalizedDays * DAY_MS;
  return site;
}

export function isSiteExpired(site, now = Date.now()) {
  return Number.isFinite(site?.blockUntil) && site.blockUntil <= now;
}

export function isSiteBlocking(site, now = Date.now()) {
  return Boolean(site) && site.enabled !== false && !isSiteExpired(site, now);
}

export function renewSiteBlock(site, now = Date.now()) {
  site.enabled = true;
  return setSiteBlockDuration(site, site.blockDurationDays, now);
}

export function getSiteDurationLabel(site, now = Date.now()) {
  if (isSiteExpired(site, now)) {
    return "Expired";
  }

  if (!Number.isFinite(site?.blockUntil)) {
    return site?.enabled === false ? "Allowed · no end date" : "No end date";
  }

  const daysLeft = Math.max(1, Math.ceil((site.blockUntil - now) / DAY_MS));
  const endDate = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric"
  }).format(new Date(site.blockUntil));
  const duration = `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left · until ${endDate}`;
  return site.enabled === false ? `Allowed · ${duration}` : duration;
}

export function getSiteShortDurationLabel(site, now = Date.now()) {
  if (isSiteExpired(site, now)) {
    return "Expired";
  }

  if (!Number.isFinite(site?.blockUntil)) {
    return site?.enabled === false ? "Allowed" : "Forever";
  }

  const daysLeft = Math.max(1, Math.ceil((site.blockUntil - now) / DAY_MS));
  if (site.enabled === false) {
    return "Allowed";
  }
  return `${daysLeft}d left`;
}

export function createSiteId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `site-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createSite({
  domain,
  messageId = DEFAULT_PRESET_ID,
  customMessage = "",
  enabled = true,
  blockDurationDays = null,
  now = Date.now()
}) {
  const site = {
    id: createSiteId(),
    domain: normalizeDomain(domain),
    enabled: Boolean(enabled),
    messageId: PRESET_IDS.has(messageId) ? messageId : DEFAULT_PRESET_ID,
    customMessage: String(customMessage).trim().slice(0, MAX_MESSAGE_LENGTH),
    createdAt: now,
    blockDurationDays: null,
    blockUntil: null
  };

  return setSiteBlockDuration(site, blockDurationDays, now);
}

export function createDefaultState() {
  return {
    version: STATE_VERSION,
    sites: [],
    pausedUntil: null
  };
}

export function sanitizeState(value) {
  const state = createDefaultState();
  const seenDomains = new Set();
  const rawSites = Array.isArray(value?.sites) ? value.sites.slice(0, MAX_SITES) : [];

  for (const [index, rawSite] of rawSites.entries()) {
    try {
      const domain = normalizeDomain(rawSite?.domain ?? "");
      if (seenDomains.has(domain)) {
        continue;
      }

      seenDomains.add(domain);
      const createdAt = Number.isFinite(rawSite.createdAt)
        ? rawSite.createdAt
        : Date.now();
      const storedBlockUntil =
        Number.isFinite(rawSite.blockUntil) && rawSite.blockUntil > 0
          ? rawSite.blockUntil
          : null;
      let blockDurationDays = null;

      try {
        blockDurationDays = normalizeBlockDurationDays(rawSite.blockDurationDays);
      } catch {
        blockDurationDays = null;
      }

      if (blockDurationDays === null && storedBlockUntil) {
        blockDurationDays = Math.min(
          MAX_BLOCK_DAYS,
          Math.max(1, Math.ceil((storedBlockUntil - createdAt) / DAY_MS))
        );
      }

      state.sites.push({
        id:
          typeof rawSite.id === "string" && rawSite.id.trim()
            ? rawSite.id
            : `recovered-${index}-${domain}`,
        domain,
        enabled: rawSite.enabled !== false,
        messageId: PRESET_IDS.has(rawSite.messageId)
          ? rawSite.messageId
          : DEFAULT_PRESET_ID,
        customMessage: String(rawSite.customMessage ?? "")
          .trim()
          .slice(0, MAX_MESSAGE_LENGTH),
        createdAt,
        blockDurationDays,
        blockUntil:
          storedBlockUntil ??
          (blockDurationDays === null
            ? null
            : createdAt + blockDurationDays * DAY_MS)
      });
    } catch {
      // Ignore malformed stored entries while preserving every valid site.
    }
  }

  if (Number.isFinite(value?.pausedUntil) && value.pausedUntil > 0) {
    state.pausedUntil = value.pausedUntil;
  }

  return state;
}

export function isPaused(state, now = Date.now()) {
  return Number.isFinite(state?.pausedUntil) && state.pausedUntil > now;
}

export function getPauseDescription(pausedUntil, now = Date.now()) {
  if (!Number.isFinite(pausedUntil) || pausedUntil <= now) {
    return "";
  }

  const formatter = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  });
  return `Paused until ${formatter.format(new Date(pausedUntil))}`;
}
