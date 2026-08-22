import {
  MAX_CUSTOM_PARAMETERS,
  MAX_EXCLUDED_HOSTNAMES,
  isBuiltInTrackingParameter,
  normalizeHostname,
  normalizeParameterName
} from "./lib/core.js";
import {
  STATE_KEY,
  STATS_KEY,
  restoreDefaultSettings,
  sanitizeState,
  sanitizeStats
} from "./lib/state.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  statusPill: document.querySelector("#statusPill"),
  statusLabel: document.querySelector("#statusLabel"),
  heroTotal: document.querySelector("#heroTotal"),
  settingsGrid: document.querySelector("#settingsGrid"),
  parameterForm: document.querySelector("#parameterForm"),
  parameterInput: document.querySelector("#parameterInput"),
  parameterList: document.querySelector("#parameterList"),
  hostnameForm: document.querySelector("#hostnameForm"),
  hostnameInput: document.querySelector("#hostnameInput"),
  hostnameList: document.querySelector("#hostnameList"),
  parameterTotal: document.querySelector("#parameterTotal"),
  linkTotal: document.querySelector("#linkTotal"),
  addressTotal: document.querySelector("#addressTotal"),
  lastCleaned: document.querySelector("#lastCleaned"),
  restoreButton: document.querySelector("#restoreButton"),
  clearStatsButton: document.querySelector("#clearStatsButton"),
  toast: document.querySelector("#toast")
};

const numberFormatter = new Intl.NumberFormat();
const settingLabels = {
  enabled: "Link Scrub",
  cleanPageLinks: "Page-link cleaning",
  cleanAddressBar: "Address-bar cleaning",
  showBadge: "Badge feedback"
};

let state;
let toastTimer;

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  elements.toast.setAttribute("role", error ? "alert" : "status");
  toastTimer = setTimeout(() => {
    elements.toast.classList.remove("visible");
  }, 2800);
}

function formatCount(value) {
  return numberFormatter.format(value);
}

function createEmptyList(message) {
  const empty = document.createElement("div");
  empty.className = "empty-list";
  empty.textContent = message;
  return empty;
}

function createEntry(value, type) {
  const row = document.createElement("div");
  row.className = "entry-row";

  const label = document.createElement("code");
  label.textContent = value;
  label.title = value;

  const remove = document.createElement("button");
  remove.type = "button";
  remove.dataset.removeType = type;
  remove.dataset.value = value;
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", `Remove ${value}`);

  row.append(label, remove);
  return row;
}

function renderLists() {
  elements.parameterList.replaceChildren(
    ...(state.customParameters.length > 0
      ? state.customParameters.map((value) => createEntry(value, "parameter"))
      : [createEmptyList("Built-in tracking names are already covered.")])
  );
  elements.hostnameList.replaceChildren(
    ...(state.excludedHostnames.length > 0
      ? state.excludedHostnames.map((value) => createEntry(value, "hostname"))
      : [createEmptyList("No excluded hostnames. Scrubbing can run everywhere.")])
  );
}

function render() {
  elements.statusPill.classList.toggle("paused", !state.enabled);
  elements.statusLabel.textContent = state.enabled
    ? "Scrubbing active"
    : "Scrubbing paused";

  for (const toggle of elements.settingsGrid.querySelectorAll("[data-setting]")) {
    const setting = toggle.dataset.setting;
    const enabled = state[setting];
    toggle.setAttribute("aria-checked", String(enabled));
    toggle.setAttribute(
      "aria-label",
      `${enabled ? "Disable" : "Enable"} ${settingLabels[setting]}`
    );
  }

  elements.heroTotal.textContent = formatCount(
    state.stats.totalParametersRemoved
  );
  elements.parameterTotal.textContent = formatCount(
    state.stats.totalParametersRemoved
  );
  elements.linkTotal.textContent = formatCount(state.stats.linksCleaned);
  elements.addressTotal.textContent = formatCount(
    state.stats.addressesCleaned
  );
  elements.lastCleaned.textContent = state.stats.lastCleanedAt
    ? `Last cleanup ${new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short"
      }).format(new Date(state.stats.lastCleanedAt))}`
    : "No cleanups recorded yet.";

  renderLists();
}

async function persist(message) {
  state = await saveState(state);
  render();
  showToast(message);
}

elements.settingsGrid.addEventListener("click", async (event) => {
  const toggle = event.target.closest("[data-setting]");
  if (!toggle) {
    return;
  }

  const setting = toggle.dataset.setting;
  if (!Object.hasOwn(settingLabels, setting)) {
    return;
  }

  state[setting] = !state[setting];
  try {
    await persist(
      `${settingLabels[setting]} ${state[setting] ? "enabled" : "disabled"}.`
    );
  } catch (error) {
    showToast(error.message, true);
  }
});

elements.parameterForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  try {
    const name = normalizeParameterName(elements.parameterInput.value);
    if (isBuiltInTrackingParameter(name)) {
      throw new Error(`${name} is already covered by the built-in scrubber.`);
    }
    if (state.customParameters.includes(name)) {
      throw new Error(`${name} is already in your custom list.`);
    }
    if (state.customParameters.length >= MAX_CUSTOM_PARAMETERS) {
      throw new Error(
        `Custom tracking names are limited to ${MAX_CUSTOM_PARAMETERS}.`
      );
    }

    state.customParameters.push(name);
    await persist(`${name} will now be scrubbed.`);
    elements.parameterForm.reset();
    elements.parameterInput.focus();
  } catch (error) {
    showToast(error.message, true);
  }
});

elements.hostnameForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  try {
    const hostname = normalizeHostname(elements.hostnameInput.value);
    if (state.excludedHostnames.includes(hostname)) {
      throw new Error(`${hostname} is already excluded.`);
    }
    if (state.excludedHostnames.length >= MAX_EXCLUDED_HOSTNAMES) {
      throw new Error(
        `Excluded hostnames are limited to ${MAX_EXCLUDED_HOSTNAMES}.`
      );
    }

    state.excludedHostnames.push(hostname);
    await persist(`${hostname} will stay untouched.`);
    elements.hostnameForm.reset();
    elements.hostnameInput.focus();
  } catch (error) {
    showToast(error.message, true);
  }
});

function handleListRemoval(event) {
  const button = event.target.closest("[data-remove-type]");
  if (!button) {
    return Promise.resolve();
  }

  const { removeType, value } = button.dataset;
  if (removeType === "parameter") {
    state.customParameters = state.customParameters.filter(
      (entry) => entry !== value
    );
    return persist(`${value} removed from your custom list.`);
  }
  if (removeType === "hostname") {
    state.excludedHostnames = state.excludedHostnames.filter(
      (entry) => entry !== value
    );
    return persist(`${value} can be scrubbed again.`);
  }

  return Promise.resolve();
}

elements.parameterList.addEventListener("click", (event) => {
  handleListRemoval(event).catch((error) => showToast(error.message, true));
});
elements.hostnameList.addEventListener("click", (event) => {
  handleListRemoval(event).catch((error) => showToast(error.message, true));
});

elements.restoreButton.addEventListener("click", async () => {
  if (!window.confirm("Restore all Link Scrub settings to their defaults?")) {
    return;
  }

  state = restoreDefaultSettings(state);
  try {
    await persist("Default settings restored. Cleanup totals were kept.");
  } catch (error) {
    showToast(error.message, true);
  }
});

elements.clearStatsButton.addEventListener("click", async () => {
  if (!window.confirm("Clear all local Link Scrub cleanup totals?")) {
    return;
  }

  try {
    const response = await extensionApi.runtime.sendMessage({
      type: "link-scrub:clear-stats"
    });
    if (!response?.ok) {
      throw new Error(response?.error ?? "Cleanup totals could not be cleared.");
    }
    state.stats = sanitizeStats(response.stats);
    render();
    showToast("Local cleanup totals cleared.");
  } catch (error) {
    showToast(error.message, true);
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !state) {
    return;
  }
  if (changes[STATE_KEY]?.newValue) {
    const stats = state.stats;
    state = sanitizeState(changes[STATE_KEY].newValue);
    state.stats = stats;
    render();
  }
  if (changes[STATS_KEY]) {
    state.stats = sanitizeStats(changes[STATS_KEY].newValue);
    render();
  }
});

async function initialize() {
  state = await loadState();
  render();
}

initialize().catch((error) => {
  console.error("Link Scrub could not initialize its settings.", error);
  showToast("Link Scrub could not load. Refresh to try again.", true);
});
