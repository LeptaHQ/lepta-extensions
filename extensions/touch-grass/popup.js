import {
  MESSAGE_PRESETS,
  STATE_KEY,
  createSite,
  findSiteForUrl,
  getPauseDescription,
  getSiteDurationLabel,
  getSiteMessage,
  getSiteShortDurationLabel,
  isBlockableUrl,
  isPaused,
  isSiteBlocking,
  isSiteExpired,
  normalizeDomain,
  renewSiteBlock,
  sanitizeState
} from "./lib/core.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  statusBadge: document.querySelector("#statusBadge"),
  statusText: document.querySelector("#statusText"),
  summaryCopy: document.querySelector("#summaryCopy"),
  pauseButton: document.querySelector("#pauseButton"),
  currentDomain: document.querySelector("#currentDomain"),
  currentSiteMark: document.querySelector("#currentSiteMark"),
  quickAddForm: document.querySelector("#quickAddForm"),
  presetSelect: document.querySelector("#presetSelect"),
  durationSelect: document.querySelector("#durationSelect"),
  customMessageGroup: document.querySelector("#customMessageGroup"),
  customMessage: document.querySelector("#customMessage"),
  alreadyBlocked: document.querySelector("#alreadyBlocked"),
  currentMessage: document.querySelector("#currentMessage"),
  currentTiming: document.querySelector("#currentTiming"),
  currentToggle: document.querySelector("#currentToggle"),
  unsupportedState: document.querySelector("#unsupportedState"),
  recentSection: document.querySelector("#recentSection"),
  recentList: document.querySelector("#recentList"),
  siteCount: document.querySelector("#siteCount"),
  manageButton: document.querySelector("#manageButton"),
  toast: document.querySelector("#toast")
};

let state;
let currentTab;
let toastTimer;

function populateMessageOptions() {
  const options = MESSAGE_PRESETS.map((preset) => {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.label;
    return option;
  });
  elements.presetSelect.replaceChildren(...options);
}

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2400);
}

function describeDuration(durationDays) {
  if (durationDays === null) {
    return "with no end date";
  }
  return `for ${durationDays} ${durationDays === 1 ? "day" : "days"}`;
}

function renderRecentSites() {
  const sites = [...state.sites]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, 4);

  elements.siteCount.textContent = `${state.sites.length} ${
    state.sites.length === 1 ? "site" : "sites"
  }`;

  if (!sites.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Nothing here yet. Add this tab to start.";
    elements.recentList.replaceChildren(empty);
    return;
  }

  const cards = sites.map((site) => {
    const blocking = isSiteBlocking(site);
    const card = document.createElement("div");
    card.className = "recent-item";

    const mark = document.createElement("span");
    mark.className = "mini-mark";
    mark.textContent = site.domain.at(0) ?? "?";

    const details = document.createElement("div");
    details.className = "recent-details";

    const domain = document.createElement("span");
    domain.className = "recent-domain";
    domain.textContent = site.domain;

    const timing = document.createElement("span");
    timing.className = "recent-time";
    timing.textContent = getSiteShortDurationLabel(site);

    details.append(domain, timing);

    const toggle = document.createElement("button");
    toggle.className = "mini-toggle";
    toggle.type = "button";
    toggle.dataset.siteId = site.id;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(blocking));
    toggle.setAttribute(
      "aria-label",
      `${blocking ? "Allow" : "Block"} ${site.domain}`
    );

    card.append(mark, details, toggle);
    return card;
  });

  elements.recentList.replaceChildren(...cards);
}

function render() {
  const paused = isPaused(state);
  const activeCount = state.sites.filter((site) => isSiteBlocking(site)).length;
  const currentSite = currentTab?.url
    ? findSiteForUrl(state.sites, currentTab.url)
    : null;

  elements.statusBadge.classList.toggle("paused", paused);
  elements.statusText.textContent = paused ? "Paused" : "Active";
  elements.summaryCopy.textContent = paused
    ? getPauseDescription(state.pausedUntil)
    : `${activeCount} ${activeCount === 1 ? "site is" : "sites are"} protected`;
  elements.pauseButton.textContent = paused ? "Resume" : "Pause 15m";

  const blockable = isBlockableUrl(currentTab?.url);
  elements.quickAddForm.classList.toggle("hidden", !blockable || Boolean(currentSite));
  elements.alreadyBlocked.classList.toggle("hidden", !currentSite);
  elements.unsupportedState.classList.toggle("hidden", blockable);

  if (blockable) {
    const domain = normalizeDomain(currentTab.url);
    elements.currentDomain.textContent = domain;
    elements.currentSiteMark.textContent = domain.at(0) ?? "?";
  } else {
    elements.currentDomain.textContent = "Browser page";
    elements.currentSiteMark.textContent = "R";
  }

  if (currentSite) {
    elements.currentMessage.textContent = `“${getSiteMessage(currentSite)}”`;
    elements.currentTiming.textContent = getSiteDurationLabel(currentSite);
    elements.currentToggle.textContent = isSiteBlocking(currentSite)
      ? "Let this site through"
      : isSiteExpired(currentSite)
        ? `Restart ${currentSite.blockDurationDays ?? "unlimited"}${
            currentSite.blockDurationDays ? "-day" : ""
          } block`
        : "Block this site again";
  }

  renderRecentSites();
}

async function persist(nextState, successMessage) {
  state = await saveState(nextState);
  render();
  if (successMessage) {
    showToast(successMessage);
  }
}

elements.presetSelect.addEventListener("change", () => {
  elements.customMessageGroup.classList.toggle(
    "hidden",
    elements.presetSelect.value !== "custom"
  );
  if (elements.presetSelect.value === "custom") {
    elements.customMessage.focus();
  }
});

elements.quickAddForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  try {
    const domain = normalizeDomain(currentTab.url);
    const messageId = elements.presetSelect.value;
    const customMessage = elements.customMessage.value.trim();
    const blockDurationDays = elements.durationSelect.value
      ? Number(elements.durationSelect.value)
      : null;

    if (messageId === "custom" && !customMessage) {
      throw new Error("Write a custom message first.");
    }

    if (state.sites.some((site) => site.domain === domain)) {
      throw new Error(`${domain} is already on your quiet list.`);
    }

    state.sites.push(
      createSite({ domain, messageId, customMessage, blockDurationDays })
    );
    await persist(state, `${domain} blocked ${describeDuration(blockDurationDays)}.`);
    elements.customMessage.value = "";
  } catch (error) {
    showToast(error.message);
  }
});

elements.currentToggle.addEventListener("click", async () => {
  const currentSite = findSiteForUrl(state.sites, currentTab?.url);
  if (!currentSite) {
    return;
  }

  const wasBlocking = isSiteBlocking(currentSite);
  if (wasBlocking) {
    currentSite.enabled = false;
  } else {
    renewSiteBlock(currentSite);
  }

  try {
    await persist(
      state,
      wasBlocking
        ? `${currentSite.domain} can open now.`
        : `${currentSite.domain} blocked ${describeDuration(
            currentSite.blockDurationDays
          )}.`
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.recentList.addEventListener("click", async (event) => {
  const toggle = event.target.closest("[data-site-id]");
  if (!toggle) {
    return;
  }

  const site = state.sites.find((candidate) => candidate.id === toggle.dataset.siteId);
  if (!site) {
    return;
  }

  const wasBlocking = isSiteBlocking(site);
  if (wasBlocking) {
    site.enabled = false;
  } else {
    renewSiteBlock(site);
  }

  try {
    await persist(
      state,
      wasBlocking
        ? `${site.domain} allowed.`
        : `${site.domain} blocked ${describeDuration(site.blockDurationDays)}.`
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.pauseButton.addEventListener("click", async () => {
  state.pausedUntil = isPaused(state) ? null : Date.now() + 15 * 60 * 1000;

  try {
    await persist(
      state,
      isPaused(state)
        ? "Touch Grass paused for 15 minutes."
        : "Touch Grass resumed."
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.manageButton.addEventListener("click", () => {
  void extensionApi.runtime.openOptionsPage();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  populateMessageOptions();
  [state, [currentTab]] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ active: true, currentWindow: true })
  ]);
  render();
}

initialize().catch((error) => {
  console.error("Touch Grass could not initialize its popup.", error);
  showToast("Touch Grass could not load. Reopen the popup to try again.");
});
