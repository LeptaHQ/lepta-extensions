import {
  STATE_KEY,
  countDuplicateTabs,
  getEffectiveTabUrl,
  getDefaultSessionName,
  getDomainGroup,
  getUnsupportedUrlReason,
  isRestorableUrl,
  sanitizeState
} from "./lib/core.js";
import { extensionApi, loadState } from "./lib/store.js";

const elements = {
  tabCount: document.querySelector("#tabCount"),
  duplicateCount: document.querySelector("#duplicateCount"),
  libraryCount: document.querySelector("#libraryCount"),
  snoozeCount: document.querySelector("#snoozeCount"),
  sessionName: document.querySelector("#sessionName"),
  saveForm: document.querySelector("#saveForm"),
  saveButton: document.querySelector("#saveButton"),
  archiveButton: document.querySelector("#archiveButton"),
  groupButton: document.querySelector("#groupButton"),
  openGardenButton: document.querySelector("#openGardenButton"),
  currentDomain: document.querySelector("#currentDomain"),
  snoozeOptions: document.querySelector("#snoozeOptions"),
  unsupportedNote: document.querySelector("#unsupportedNote"),
  statusLine: document.querySelector("#statusLine"),
  toast: document.querySelector("#toast")
};

let state;
let windowTabs = [];
let currentTab;
let currentWindowId;
let fileAccessAllowed = false;
let toastTimer;
let busy = false;

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 3200);
}

function setBusy(nextBusy, label = "") {
  busy = nextBusy;
  for (const control of document.querySelectorAll("button, input")) {
    control.disabled = nextBusy;
  }

  if (!nextBusy) {
    renderCurrentTab();
  }
  elements.statusLine.textContent = label || (nextBusy ? "Working…" : "Ready");
}

async function sendCommand(message) {
  const response = await extensionApi.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || "Tab Garden could not complete that action.");
  }
  return response;
}

async function refreshWindow() {
  windowTabs = await extensionApi.tabs.query({ currentWindow: true });
  currentTab = windowTabs.find((tab) => tab.active) ?? windowTabs[0];
  currentWindowId = currentTab?.windowId;
  render();
}

function renderCurrentTab() {
  const effectiveUrl = getEffectiveTabUrl(currentTab);
  const fileUrl = effectiveUrl.startsWith("file:");
  const supported = isRestorableUrl(effectiveUrl) && (!fileUrl || fileAccessAllowed);
  const domain = supported ? getDomainGroup(effectiveUrl)?.label : "Browser page";
  elements.currentDomain.textContent = domain ?? "Current tab";
  elements.unsupportedNote.classList.toggle("hidden", supported);
  elements.snoozeOptions.classList.toggle("hidden", !supported);

  if (!supported) {
    elements.unsupportedNote.textContent =
      fileUrl && !fileAccessAllowed
        ? "Enable “Allow access to file URLs” for Tab Garden in chrome://extensions to snooze this file."
        : getUnsupportedUrlReason(effectiveUrl);
  }

  if (!busy) {
    for (const button of elements.snoozeOptions.querySelectorAll("button")) {
      button.disabled = !supported;
    }
  }
}

function render() {
  elements.tabCount.textContent = String(windowTabs.length);
  elements.duplicateCount.textContent = String(countDuplicateTabs(windowTabs));
  elements.libraryCount.textContent = `${state.sessions.length} saved`;
  elements.snoozeCount.textContent = pluralize(
    state.snoozes.length,
    "tab snoozed",
    "tabs snoozed"
  );
  renderCurrentTab();
}

async function runAction(label, action) {
  if (busy) {
    return;
  }

  setBusy(true, label);
  try {
    const successMessage = await action();
    state = await loadState();
    await refreshWindow();
    showToast(successMessage);
    elements.statusLine.textContent = "Ready";
  } catch (error) {
    console.error("Tab Garden popup action failed.", error);
    try {
      state = await loadState();
      await refreshWindow();
    } catch (loadError) {
      console.error("Tab Garden could not refresh after the failed action.", loadError);
    }
    showToast(error.message, true);
    elements.statusLine.textContent = "Action needs attention";
  } finally {
    setBusy(false);
    render();
  }
}

function getSessionName() {
  const name = elements.sessionName.value.trim();
  if (!name) {
    throw new Error("Name this session before saving it.");
  }
  return name;
}

elements.saveForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void runAction("Saving this window…", async () => {
    const response = await sendCommand({
      type: "save-window",
      name: getSessionName(),
      windowId: currentWindowId
    });
    elements.sessionName.value = getDefaultSessionName();
    const skipped =
      response.unsupportedCount +
      response.excludedPinnedCount +
      response.retentionLimitedCount;
    return `Saved ${pluralize(response.session.tabs.length, "tab")}${
      skipped ? `; ${pluralize(skipped, "tab")} excluded` : ""
    }.`;
  });
});

elements.archiveButton.addEventListener("click", () => {
  let name;
  try {
    name = getSessionName();
  } catch (error) {
    showToast(error.message, true);
    return;
  }

  const approved = window.confirm(
    "Archive this window now? Tab Garden saves restorable tabs first, then closes eligible non-pinned tabs. The active tab stays open as a safety tab."
  );
  if (!approved) {
    return;
  }

  void runAction("Archiving this window…", async () => {
    const response = await sendCommand({
      type: "archive-window",
      name,
      windowId: currentWindowId
    });
    elements.sessionName.value = getDefaultSessionName();
    const warning = response.closeFailures
      ? ` ${pluralize(response.closeFailures, "tab")} could not be closed.`
      : "";
    const changed = response.revalidationSkipped
      ? ` ${pluralize(
          response.revalidationSkipped,
          "tab"
        )} changed or became protected and stayed open.`
      : "";
    const limited = response.retentionLimitedCount
      ? ` ${pluralize(
          response.retentionLimitedCount,
          "tab"
        )} exceeded the per-session limit and stayed open.`
      : "";
    const bookkeeping = response.warningMessage
      ? ` ${response.warningMessage}`
      : "";
    return `Archived ${pluralize(response.session.tabs.length, "tab")} and closed ${
      response.closedCount
    }.${warning}${changed}${limited}${bookkeeping}`;
  });
});

elements.groupButton.addEventListener("click", () => {
  void runAction("Grouping this window…", async () => {
    const response = await sendCommand({
      type: "group-window",
      windowId: currentWindowId
    });
    if (!response.groupedTabs) {
      throw new Error("No valid, unpinned tabs were available to group.");
    }
    const warning = response.failureCount
      ? ` ${pluralize(response.failureCount, "item")} needs attention.`
      : "";
    return `Grouped ${pluralize(response.groupedTabs, "tab")} into ${pluralize(
      response.groupedDomains,
      "domain"
    )}.${warning}${response.warningMessage ? ` ${response.warningMessage}` : ""}`;
  });
});

elements.snoozeOptions.addEventListener("click", (event) => {
  const button = event.target.closest("[data-snooze]");
  if (!button || !currentTab) {
    return;
  }

  void runAction(`Snoozing for ${button.textContent.toLowerCase()}…`, async () => {
    const response = await sendCommand({
      type: "snooze-tab",
      tabId: currentTab.id,
      presetId: button.dataset.snooze
    });
    return `Snoozed until ${button.textContent.toLowerCase()}.${
      response.warningMessage ? ` ${response.warningMessage}` : ""
    }`;
  });
});

elements.openGardenButton.addEventListener("click", () => {
  void extensionApi.runtime.openOptionsPage();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  elements.sessionName.value = getDefaultSessionName();
  [state, windowTabs, fileAccessAllowed] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ currentWindow: true }),
    extensionApi.extension.isAllowedFileSchemeAccess()
  ]);
  currentTab = windowTabs.find((tab) => tab.active) ?? windowTabs[0];
  currentWindowId = currentTab?.windowId;
  elements.statusLine.textContent = "Ready";
  render();
}

initialize().catch((error) => {
  console.error("Tab Garden could not initialize its popup.", error);
  elements.statusLine.textContent = "Tab Garden could not load";
  showToast("Tab Garden could not load. Reopen the popup to try again.", true);
});
