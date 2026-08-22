import { STATE_KEY, isPaused, isSiteBlocking } from "./lib/core.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const RULE_ID_START = 10_000;
const PAUSE_ALARM = "touch-grass-pause-ended";
const SITE_EXPIRY_ALARM = "touch-grass-site-expired";
const LEGACY_ALARMS = ["rest-pause-ended", "rest-site-expired"];
let syncQueue = Promise.resolve();

function createRedirectUrl(site) {
  const redirectUrl = new URL(extensionApi.runtime.getURL("blocked.html"));
  redirectUrl.searchParams.set("site", site.id);
  redirectUrl.searchParams.set("domain", site.domain);
  return redirectUrl.toString();
}

async function syncBlockingRules() {
  const state = await loadState();
  const existingRules = await extensionApi.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existingRules
    .filter((rule) => rule.id >= RULE_ID_START)
    .map((rule) => rule.id);

  await Promise.all([
    extensionApi.alarms.clear(PAUSE_ALARM),
    extensionApi.alarms.clear(SITE_EXPIRY_ALARM),
    ...LEGACY_ALARMS.map((alarmName) => extensionApi.alarms.clear(alarmName))
  ]);

  if (isPaused(state)) {
    extensionApi.alarms.create(PAUSE_ALARM, { when: state.pausedUntil });
  } else {
    const nextExpiry = state.sites
      .filter(
        (site) =>
          site.enabled &&
          Number.isFinite(site.blockUntil) &&
          site.blockUntil > Date.now()
      )
      .reduce(
        (earliest, site) => Math.min(earliest, site.blockUntil),
        Number.POSITIVE_INFINITY
      );

    if (Number.isFinite(nextExpiry)) {
      extensionApi.alarms.create(SITE_EXPIRY_ALARM, { when: nextExpiry });
    }
  }

  const addRules = isPaused(state)
    ? []
    : state.sites.map((site, index) => ({
        id: RULE_ID_START + index,
        priority: site.domain.split(".").length,
        action: isSiteBlocking(site)
          ? {
              type: "redirect",
              redirect: {
                url: createRedirectUrl(site)
              }
            }
          : {
              type: "allow"
            },
        condition: {
          requestDomains: [site.domain],
          resourceTypes: ["main_frame"]
        }
      }));

  await extensionApi.declarativeNetRequest.updateDynamicRules({
    removeRuleIds,
    addRules
  });
}

function queueRuleSync() {
  syncQueue = syncQueue
    .then(syncBlockingRules)
    .catch((error) => {
      console.error("Touch Grass could not update its blocking rules.", error);
    });
  return syncQueue;
}

extensionApi.runtime.onInstalled.addListener((details) => {
  void queueRuleSync();

  if (details.reason === "install") {
    void extensionApi.runtime.openOptionsPage();
  }
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueRuleSync();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]) {
    void queueRuleSync();
  }
});

extensionApi.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SITE_EXPIRY_ALARM) {
    void queueRuleSync();
    return;
  }

  if (alarm.name !== PAUSE_ALARM) {
    return;
  }

  void loadState()
    .then((state) => {
      if (state.pausedUntil && state.pausedUntil <= Date.now()) {
        state.pausedUntil = null;
        return saveState(state);
      }
      return state;
    })
    .then(queueRuleSync)
    .catch((error) => {
      console.error("Touch Grass could not resume its blocking rules.", error);
    });
});

void queueRuleSync();
