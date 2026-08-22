import {
  STATE_KEY,
  STATS_KEY,
  applyCleanupStatsDelta,
  createDefaultStats,
  sanitizeState,
  sanitizeStats
} from "./lib/state.js";
import {
  loadState,
  saveStats,
  updateStats
} from "./lib/store.js";

const MESSAGE_PREFIX = "link-scrub:";
const MAX_REPORTED_COUNT = 1_000_000;
const tabCounts = new Map();

let cachedState = null;
let statePromise = null;
let statsQueue = Promise.resolve();

function normalizeCount(value) {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(MAX_REPORTED_COUNT, Math.floor(value));
}

function getState() {
  if (!statePromise) {
    statePromise = loadState()
      .then((state) => {
        cachedState = state;
        return state;
      })
      .catch((error) => {
        statePromise = null;
        throw error;
      });
  }
  return statePromise;
}

function initializeStoredState() {
  const operation = statsQueue.then(async () => {
    const state = await loadState();
    state.stats = await saveStats(state.stats);
    cachedState = state;
    return state;
  });

  statsQueue = operation.catch((error) => {
    console.error("Link Scrub could not initialize its local state.", error);
  });
  statePromise = operation.catch((error) => {
    statePromise = null;
    throw error;
  });
  return statePromise;
}

function formatBadgeCount(count) {
  if (count <= 0) {
    return "";
  }
  return count > 999 ? "999+" : String(count);
}

async function updateTabBadge(tabId, count, state = cachedState) {
  if (!Number.isInteger(tabId)) {
    return;
  }

  const currentState = state ?? (await getState());
  const text =
    currentState.enabled && currentState.showBadge
      ? formatBadgeCount(count)
      : "";
  await chrome.action.setBadgeText({ tabId, text });
}

async function refreshKnownBadges() {
  const state = await getState();
  await Promise.all(
    [...tabCounts.entries()].map(([tabId, count]) =>
      updateTabBadge(tabId, count, state)
    )
  );
}

function queueStatsUpdate(delta) {
  const operation = statsQueue.then(async () => {
    await getState();
    const stats = await updateStats((current) =>
      applyCleanupStatsDelta(current, delta)
    );
    cachedState = {
      ...(cachedState ?? sanitizeState()),
      stats
    };
    statePromise = Promise.resolve(cachedState);
    return stats;
  });

  statsQueue = operation.catch((error) => {
    console.error("Link Scrub could not update its local cleanup totals.", error);
  });
  return operation;
}

function queueStatsClear() {
  const operation = statsQueue.then(async () => {
    await getState();
    const stats = await saveStats(createDefaultStats());
    if (cachedState) {
      cachedState = {
        ...cachedState,
        stats
      };
      statePromise = Promise.resolve(cachedState);
    }
    return stats;
  });

  statsQueue = operation.catch((error) => {
    console.error("Link Scrub could not clear its local cleanup totals.", error);
  });
  return operation;
}

async function handleCleanupRecord(message, sender) {
  const tabId = sender.tab?.id;
  const pageCount = normalizeCount(message.pageCount);
  const delta = {
    parameterCount: normalizeCount(message.parameterCount),
    linksCleaned: normalizeCount(message.linksCleaned),
    addressesCleaned: normalizeCount(message.addressesCleaned)
  };

  if (Number.isInteger(tabId)) {
    tabCounts.set(tabId, pageCount);
  }

  const tasks = [updateTabBadge(tabId, pageCount)];
  if (
    delta.parameterCount > 0 ||
    delta.linksCleaned > 0 ||
    delta.addressesCleaned > 0
  ) {
    tasks.push(queueStatsUpdate(delta));
  }
  await Promise.all(tasks);

  return { ok: true };
}

async function handleBadgeSync(message, sender) {
  const tabId = sender.tab?.id;
  const pageCount = normalizeCount(message.pageCount);

  if (Number.isInteger(tabId)) {
    tabCounts.set(tabId, pageCount);
  }
  await updateTabBadge(tabId, pageCount);
  return { ok: true };
}

async function handleStatsClear() {
  const stats = await queueStatsClear();
  return { ok: true, stats };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    sender.id !== chrome.runtime.id ||
    typeof message?.type !== "string" ||
    !message.type.startsWith(MESSAGE_PREFIX)
  ) {
    return false;
  }

  let operation;
  if (message.type === "link-scrub:record-cleanup") {
    operation = handleCleanupRecord(message, sender);
  } else if (message.type === "link-scrub:sync-badge") {
    operation = handleBadgeSync(message, sender);
  } else if (message.type === "link-scrub:clear-stats") {
    operation = handleStatsClear();
  } else {
    return false;
  }

  operation
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }

  if (changes[STATS_KEY] && cachedState) {
    cachedState = {
      ...cachedState,
      stats: sanitizeStats(changes[STATS_KEY].newValue)
    };
    statePromise = Promise.resolve(cachedState);
  }
  if (!changes[STATE_KEY]) {
    return;
  }

  const previousState = cachedState;
  if (changes[STATE_KEY].newValue) {
    const currentStats = cachedState?.stats;
    cachedState = sanitizeState(changes[STATE_KEY].newValue);
    if (currentStats) {
      cachedState.stats = currentStats;
    }
    statePromise = Promise.resolve(cachedState);
  } else {
    cachedState = null;
    statePromise = null;
  }

  if (
    !previousState ||
    !cachedState ||
    previousState.enabled !== cachedState.enabled ||
    previousState.showBadge !== cachedState.showBadge
  ) {
    refreshKnownBadges().catch((error) => {
      console.error("Link Scrub could not refresh its badge feedback.", error);
    });
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") {
    return;
  }

  tabCounts.delete(tabId);
  chrome.action.setBadgeText({ tabId, text: "" }).catch((error) => {
    console.error("Link Scrub could not reset a navigating tab badge.", error);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCounts.delete(tabId);
});

async function initialize() {
  const colorTasks = [
    chrome.action.setBadgeBackgroundColor({ color: "#FFD84A" })
  ];
  if (chrome.action.setBadgeTextColor) {
    colorTasks.push(chrome.action.setBadgeTextColor({ color: "#171309" }));
  }

  await Promise.all([...colorTasks, initializeStoredState()]);
}

initialize().catch((error) => {
  console.error("Link Scrub could not initialize its service worker.", error);
});
