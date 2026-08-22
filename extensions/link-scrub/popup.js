import { cleanUrl, isUrlExcluded } from "./lib/core.js";
import { STATE_KEY, sanitizeState } from "./lib/state.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  masterLabel: document.querySelector("#masterLabel"),
  masterToggle: document.querySelector("#masterToggle"),
  statusEyebrow: document.querySelector("#statusEyebrow"),
  statusTitle: document.querySelector("#statusTitle"),
  statusCopy: document.querySelector("#statusCopy"),
  originalUrl: document.querySelector("#originalUrl"),
  cleanUrl: document.querySelector("#cleanUrl"),
  removedCount: document.querySelector("#removedCount"),
  removedSummary: document.querySelector("#removedSummary"),
  parameterList: document.querySelector("#parameterList"),
  copyButton: document.querySelector("#copyButton"),
  cleanButton: document.querySelector("#cleanButton"),
  manageButton: document.querySelector("#manageButton"),
  toast: document.querySelector("#toast")
};

let state;
let activeTab;
let tabStatus;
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

function fallbackStatus(rawUrl) {
  const currentUrl = typeof rawUrl === "string" ? rawUrl : "";
  const excluded = isUrlExcluded(currentUrl, state.excludedHostnames);
  const result = excluded
    ? {
        url: currentUrl,
        eligible: true,
        removedParameters: [],
        removedCount: 0,
        changed: false
      }
    : cleanUrl(currentUrl, {
        customParameters: state.customParameters
      });

  return {
    originalUrl: currentUrl,
    currentUrl,
    cleanUrl: result.url,
    removedParameters: result.removedParameters,
    removedCount: result.removedCount,
    eligible: result.eligible,
    excluded,
    enabled: state.enabled,
    canClean: state.enabled && !excluded && result.changed,
    contentAvailable: false
  };
}

async function readTabStatus() {
  const fallback = fallbackStatus(activeTab?.url);
  if (!Number.isInteger(activeTab?.id) || !fallback.eligible) {
    return fallback;
  }

  try {
    const response = await extensionApi.tabs.sendMessage(activeTab.id, {
      type: "link-scrub:get-status"
    });
    if (!response?.ok || !response.status) {
      return fallback;
    }
    return {
      ...response.status,
      contentAvailable: true
    };
  } catch {
    return fallback;
  }
}

function uniqueParameterNames(names) {
  const seen = new Set();
  return names.filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function createParameterChip(name) {
  const chip = document.createElement("span");
  chip.className = "parameter-chip";
  chip.textContent = name;
  return chip;
}

function renderStatusCopy() {
  if (!state.enabled) {
    elements.statusEyebrow.textContent = "Scrubbing paused";
    elements.statusTitle.textContent = "Links are passing through";
    elements.statusCopy.textContent =
      "Turn Link Scrub on to remove known tracking parameters.";
    return;
  }
  if (tabStatus.excluded) {
    elements.statusEyebrow.textContent = "Excluded hostname";
    elements.statusTitle.textContent = "This site stays untouched";
    elements.statusCopy.textContent =
      "Remove it from the keep list in settings to scrub here.";
    return;
  }
  if (!tabStatus.eligible) {
    elements.statusEyebrow.textContent = "Protected page";
    elements.statusTitle.textContent = "This address stays untouched";
    elements.statusCopy.textContent =
      "Only regular http and https links can be scrubbed.";
    return;
  }
  if (tabStatus.removedCount > 0 && tabStatus.currentUrl === tabStatus.cleanUrl) {
    elements.statusEyebrow.textContent = "Scrub complete";
    elements.statusTitle.textContent = "Tracking washed away";
    elements.statusCopy.textContent =
      "The destination and functional query data were preserved.";
    return;
  }
  if (tabStatus.removedCount > 0) {
    elements.statusEyebrow.textContent = "Trackers detected";
    elements.statusTitle.textContent = "This link is ready to scrub";
    elements.statusCopy.textContent =
      "Known tracking data can be removed without reloading.";
    return;
  }

  elements.statusEyebrow.textContent = "Current tab";
  elements.statusTitle.textContent = "Already squeaky clean";
  elements.statusCopy.textContent =
    "No built-in or custom tracking parameters were found.";
}

function renderCleanButton() {
  const canClean =
    state.enabled &&
    tabStatus.eligible &&
    !tabStatus.excluded &&
    tabStatus.removedCount > 0 &&
    tabStatus.currentUrl !== tabStatus.cleanUrl;
  const unavailable = !tabStatus.contentAvailable && canClean;
  elements.cleanButton.disabled = !canClean;

  if (!state.enabled) {
    elements.cleanButton.textContent = "Scrubbing paused";
  } else if (tabStatus.excluded) {
    elements.cleanButton.textContent = "Site excluded";
  } else if (!tabStatus.eligible) {
    elements.cleanButton.textContent = "Not available";
  } else if (canClean) {
    elements.cleanButton.textContent = unavailable
      ? "Reload tab first"
      : "Clean this tab";
    elements.cleanButton.disabled = unavailable;
  } else {
    elements.cleanButton.textContent = "Already clean";
  }
}

function render() {
  elements.masterLabel.textContent = state.enabled ? "On" : "Paused";
  elements.masterToggle.setAttribute("aria-checked", String(state.enabled));
  elements.masterToggle.setAttribute(
    "aria-label",
    state.enabled ? "Pause Link Scrub" : "Turn on Link Scrub"
  );

  tabStatus.enabled = state.enabled;
  elements.originalUrl.textContent = tabStatus.originalUrl || "Unavailable";
  elements.cleanUrl.textContent = tabStatus.cleanUrl || "Unavailable";
  elements.originalUrl.title = tabStatus.originalUrl || "";
  elements.cleanUrl.title = tabStatus.cleanUrl || "";

  const count = tabStatus.removedCount;
  elements.removedCount.textContent = `${count} removed`;
  elements.removedSummary.textContent =
    count === 0
      ? "Recognized tracking parameter names"
      : `${count} ${count === 1 ? "parameter" : "parameters"} removed or ready to remove`;

  const uniqueNames = uniqueParameterNames(tabStatus.removedParameters);
  if (uniqueNames.length > 0) {
    elements.parameterList.replaceChildren(
      ...uniqueNames.map(createParameterChip)
    );
  } else {
    const note = document.createElement("span");
    note.className = "clean-note";
    note.textContent = "none detected";
    elements.parameterList.replaceChildren(note);
  }

  elements.copyButton.disabled = !tabStatus.cleanUrl;
  renderStatusCopy();
  renderCleanButton();
}

elements.masterToggle.addEventListener("click", async () => {
  state.enabled = !state.enabled;
  try {
    state = await saveState(state);
    tabStatus = await readTabStatus();
    render();
    showToast(state.enabled ? "Link Scrub is on." : "Link Scrub is paused.");
  } catch (error) {
    showToast(error.message, true);
  }
});

elements.copyButton.addEventListener("click", async () => {
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("Clipboard access is unavailable.");
    }
    await navigator.clipboard.writeText(tabStatus.cleanUrl);
    showToast("Clean link copied.");
  } catch (error) {
    showToast(`Copy failed: ${error.message}`, true);
  }
});

elements.cleanButton.addEventListener("click", async () => {
  if (!Number.isInteger(activeTab?.id)) {
    showToast("This tab is unavailable.", true);
    return;
  }

  try {
    const response = await extensionApi.tabs.sendMessage(activeTab.id, {
      type: "link-scrub:clean-now"
    });
    if (!response?.ok) {
      throw new Error(response?.error ?? "The tab did not accept the cleanup.");
    }

    tabStatus = {
      ...response.status,
      contentAvailable: true
    };
    render();
    showToast(
      response.changed ? "This tab is clean." : "This tab was already clean."
    );
  } catch (error) {
    showToast(`Could not clean this tab: ${error.message}`, true);
  }
});

elements.manageButton.addEventListener("click", async () => {
  try {
    await extensionApi.runtime.openOptionsPage();
  } catch (error) {
    showToast(`Settings did not open: ${error.message}`, true);
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    if (tabStatus) {
      render();
    }
  }
});

async function initialize() {
  const [loadedState, tabs] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ active: true, currentWindow: true })
  ]);
  state = loadedState;
  [activeTab] = tabs;
  tabStatus = await readTabStatus();
  render();
}

initialize().catch((error) => {
  console.error("Link Scrub could not initialize its popup.", error);
  showToast("Link Scrub could not load. Reopen the popup to try again.", true);
});
