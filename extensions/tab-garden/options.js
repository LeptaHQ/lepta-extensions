import {
  STATE_KEY,
  getDomainGroup,
  sanitizeState
} from "./lib/core.js";
import { extensionApi, loadState } from "./lib/store.js";

const elements = {
  sessionStat: document.querySelector("#sessionStat"),
  savedTabStat: document.querySelector("#savedTabStat"),
  snoozeStat: document.querySelector("#snoozeStat"),
  restoredStat: document.querySelector("#restoredStat"),
  includePinned: document.querySelector("#includePinned"),
  restoreTarget: document.querySelector("#restoreTarget"),
  clearHistoryButton: document.querySelector("#clearHistoryButton"),
  clearSessionsButton: document.querySelector("#clearSessionsButton"),
  retryBanner: document.querySelector("#retryBanner"),
  retryTitle: document.querySelector("#retryTitle"),
  retryCopy: document.querySelector("#retryCopy"),
  searchInput: document.querySelector("#searchInput"),
  filterSelect: document.querySelector("#filterSelect"),
  snoozeSection: document.querySelector("#snoozeSection"),
  snoozeResultCount: document.querySelector("#snoozeResultCount"),
  snoozeList: document.querySelector("#snoozeList"),
  sessionSection: document.querySelector("#sessionSection"),
  sessionResultCount: document.querySelector("#sessionResultCount"),
  sessionList: document.querySelector("#sessionList"),
  emptyState: document.querySelector("#emptyState"),
  emptyTitle: document.querySelector("#emptyTitle"),
  emptyCopy: document.querySelector("#emptyCopy"),
  historyCount: document.querySelector("#historyCount"),
  historyList: document.querySelector("#historyList"),
  toast: document.querySelector("#toast")
};

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short"
});
const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit"
});

let state;
let currentWindowId;
let busy = false;
let toastTimer;

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 3400);
}

function setBusy(nextBusy) {
  busy = nextBusy;
  for (const control of document.querySelectorAll("button, input, select")) {
    control.disabled = nextBusy;
  }
}

async function sendCommand(message) {
  const response = await extensionApi.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || "Tab Garden could not complete that action.");
  }
  return response;
}

async function runAction(action) {
  if (busy) {
    return;
  }

  setBusy(true);
  try {
    const message = await action();
    state = await loadState();
    render();
    showToast(message);
  } catch (error) {
    console.error("Tab Garden dashboard action failed.", error);
    try {
      state = await loadState();
      render();
    } catch (loadError) {
      console.error("Tab Garden could not refresh after the failed action.", loadError);
    }
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

function formatDate(timestamp) {
  return dateTimeFormatter.format(new Date(timestamp));
}

function formatDueTime(dueAt) {
  const remaining = dueAt - Date.now();
  if (remaining <= 0) {
    return "Due now";
  }

  const minutes = Math.ceil(remaining / (60 * 1000));
  if (minutes < 60) {
    return `In ${pluralize(minutes, "minute")}`;
  }

  const hours = Math.ceil(minutes / 60);
  if (hours < 24) {
    return `In ${pluralize(hours, "hour")}`;
  }

  return shortDateFormatter.format(new Date(dueAt));
}

function getTabLabel(tab) {
  return getDomainGroup(tab.url)?.label ?? "Saved tab";
}

function getMark(text, fallback = "T") {
  return String(text || fallback).trim().at(0)?.toUpperCase() || fallback;
}

function createButton(text, className, action, dataset = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.dataset.action = action;
  button.disabled = busy;
  Object.assign(button.dataset, dataset);
  return button;
}

function sessionMatches(session, query) {
  if (!query) {
    return true;
  }

  return (
    session.name.toLowerCase().includes(query) ||
    session.tabs.some((tab) =>
      [tab.title, tab.url, tab.groupLabel]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(query))
    )
  );
}

function snoozeMatches(snooze, query) {
  return (
    !query ||
    [snooze.tab.title, snooze.tab.url, snooze.tab.groupLabel]
      .filter(Boolean)
      .some((value) => value.toLowerCase().includes(query))
  );
}

function createSnoozeCard(snooze) {
  const card = document.createElement("article");
  card.className = `snooze-card${snooze.lastError ? " retry" : ""}`;
  card.dataset.snoozeId = snooze.id;

  const identity = document.createElement("div");
  identity.className = "snooze-identity";

  const mark = document.createElement("span");
  mark.className = "snooze-mark";
  mark.textContent = getMark(getTabLabel(snooze.tab));

  const copy = document.createElement("div");
  copy.className = "snooze-copy";

  const title = document.createElement("h4");
  title.textContent = snooze.tab.title;
  title.title = snooze.tab.title;

  const meta = document.createElement("div");
  meta.className = "snooze-meta";

  const due = document.createElement("span");
  due.className = "snooze-due";
  due.textContent = formatDueTime(snooze.dueAt);
  due.title = formatDate(snooze.dueAt);

  const domain = document.createElement("span");
  domain.textContent = getTabLabel(snooze.tab);
  meta.append(due, domain);

  copy.append(title, meta);
  if (snooze.lastError) {
    const retry = document.createElement("span");
    retry.className = "retry-copy";
    retry.textContent = `Retry pending: ${snooze.lastError}`;
    retry.title = snooze.lastError;
    copy.append(retry);
  }

  identity.append(mark, copy);

  const actions = document.createElement("div");
  actions.className = "snooze-actions";
  const restore = createButton(
    snooze.status === "restored"
      ? "Cleaning up"
      : snooze.status === "restoring"
        ? "Restoring…"
        : "Restore now",
    "button leaf",
    "restore-snooze"
  );
  if (snooze.status === "restored" || snooze.status === "restoring") {
    restore.disabled = true;
  }
  actions.append(
    restore,
    createButton("Cancel", "button ghost", "delete-snooze")
  );

  card.append(identity, actions);
  return card;
}

function createTabRow(session, tab) {
  const row = document.createElement("div");
  row.className = "tab-row";

  const identity = document.createElement("div");
  identity.className = "tab-identity";

  const mark = document.createElement("span");
  mark.className = "tab-mark";
  mark.textContent = getMark(getTabLabel(tab));

  const copy = document.createElement("div");
  copy.className = "tab-copy";

  const title = document.createElement("strong");
  title.textContent = tab.title;
  title.title = tab.title;

  const url = document.createElement("span");
  url.className = "tab-url";
  url.textContent = tab.url;
  url.title = tab.url;

  const meta = document.createElement("div");
  meta.className = "tab-meta";
  if (tab.groupLabel) {
    const group = document.createElement("span");
    group.className = "tab-tag leaf-tag";
    group.textContent = tab.groupLabel;
    meta.append(group);
  }
  if (tab.pinned) {
    const pinned = document.createElement("span");
    pinned.className = "tab-tag pin-tag";
    pinned.textContent = "Pinned";
    meta.append(pinned);
  }

  copy.append(title, url);
  if (meta.childElementCount) {
    copy.append(meta);
  }
  identity.append(mark, copy);

  const restore = createButton("Restore tab", "restore-tab", "restore-tab", {
    sessionId: session.id,
    tabId: tab.id
  });

  row.append(identity, restore);
  return row;
}

function populateTabList(details, session) {
  const list = details.querySelector("[data-tab-list]");
  if (!details.open || list.dataset.loaded === "true") {
    return;
  }

  list.replaceChildren(...session.tabs.map((tab) => createTabRow(session, tab)));
  list.dataset.loaded = "true";
}

function createSessionCard(session) {
  const card = document.createElement("article");
  card.className = `session-card${session.source === "archive" ? " archive" : ""}`;
  card.dataset.sessionId = session.id;

  const header = document.createElement("div");
  header.className = "session-header";

  const identity = document.createElement("div");
  identity.className = "session-identity";

  const mark = document.createElement("span");
  mark.className = "session-mark";
  mark.textContent = getMark(session.name, "S");

  const copy = document.createElement("div");
  copy.className = "session-copy";

  const title = document.createElement("h4");
  title.textContent = session.name;
  title.title = session.name;

  const meta = document.createElement("div");
  meta.className = "session-meta";

  const source = document.createElement("span");
  source.className = "source-tag";
  source.textContent = session.source === "archive" ? "Archived" : "Saved";

  const count = document.createElement("span");
  count.textContent = pluralize(session.tabs.length, "tab");

  const date = document.createElement("span");
  date.textContent = formatDate(session.createdAt);

  meta.append(source, count, date);
  copy.append(title, meta);
  identity.append(mark, copy);

  const actions = document.createElement("div");
  actions.className = "session-actions";

  const restore = createButton("Restore session", "button primary", "restore-session");
  const rename = createButton("Rename", "icon-action", "rename-session");
  rename.setAttribute("aria-label", `Rename ${session.name}`);
  const remove = createButton("Delete", "icon-action delete", "delete-session");
  remove.setAttribute("aria-label", `Delete ${session.name}`);
  actions.append(restore, rename, remove);

  header.append(identity, actions);

  const details = document.createElement("details");
  details.className = "session-tabs";
  const summary = document.createElement("summary");
  summary.textContent = `Inspect ${pluralize(session.tabs.length, "saved tab")}`;
  const tabList = document.createElement("div");
  tabList.className = "tab-list";
  tabList.dataset.tabList = "";
  details.append(summary, tabList);
  details.addEventListener("toggle", () => populateTabList(details, session));

  card.append(header, details);
  return card;
}

function renderRetryBanner() {
  const failures = state.snoozes.filter((snooze) => snooze.lastError);
  elements.retryBanner.classList.toggle("hidden", failures.length === 0);
  if (!failures.length) {
    return;
  }

  elements.retryTitle.textContent = pluralize(
    failures.length,
    "snoozed tab needs attention",
    "snoozed tabs need attention"
  );
  elements.retryCopy.textContent =
    "The tabs remain safely snoozed. Tab Garden will retry automatically, or you can restore them below.";
}

function renderLibrary() {
  const query = elements.searchInput.value.trim().toLowerCase();
  const filter = elements.filterSelect.value;
  const showSnoozes = filter === "all" || filter === "snoozes";
  const showSessions =
    filter === "all" || filter === "sessions" || filter === "archives";

  const snoozes = showSnoozes
    ? state.snoozes.filter((snooze) => snoozeMatches(snooze, query))
    : [];
  const sessions = showSessions
    ? state.sessions.filter(
        (session) =>
          (filter !== "archives" || session.source === "archive") &&
          sessionMatches(session, query)
      )
    : [];

  elements.snoozeSection.classList.toggle("hidden", !showSnoozes);
  elements.sessionSection.classList.toggle("hidden", !showSessions);
  elements.snoozeResultCount.textContent = pluralize(
    snoozes.length,
    "waiting tab",
    "waiting tabs"
  );
  elements.sessionResultCount.textContent = pluralize(
    sessions.length,
    "session"
  );
  elements.snoozeList.replaceChildren(...snoozes.map(createSnoozeCard));
  elements.sessionList.replaceChildren(...sessions.map(createSessionCard));

  const noResults = snoozes.length === 0 && sessions.length === 0;
  elements.emptyState.classList.toggle("hidden", !noResults);
  if (noResults && (query || filter !== "all")) {
    elements.emptyTitle.textContent = "Nothing matches this view.";
    elements.emptyCopy.textContent = "Try a different search or show everything.";
  } else {
    elements.emptyTitle.textContent = "Your garden is open.";
    elements.emptyCopy.textContent =
      "Save a window from the toolbar popup to plant the first session.";
  }
}

function renderHistory() {
  elements.historyCount.textContent = pluralize(state.history.length, "event");
  if (!state.history.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "Activity totals will appear as you save, snooze, and restore tabs.";
    elements.historyList.replaceChildren(empty);
    return;
  }

  const labels = {
    saved: "Session saved",
    archived: "Window archived",
    restored: "Tabs restored",
    snoozed: "Tab snoozed",
    awakened: "Snooze reopened",
    grouped: "Window grouped",
    error: "Action needs attention"
  };

  const items = state.history.slice(0, 12).map((event) => {
    const item = document.createElement("article");
    item.className = "history-item";

    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = event.detail || labels[event.type] || "Garden activity";
    const time = document.createElement("span");
    time.textContent = `${labels[event.type] ?? "Activity"} · ${formatDate(
      event.createdAt
    )}`;
    copy.append(title, time);

    const count = document.createElement("strong");
    count.className = "history-count";
    count.textContent = event.count ? String(event.count) : "·";
    item.append(copy, count);
    return item;
  });
  elements.historyList.replaceChildren(...items);
}

function render() {
  const savedTabCount = state.sessions.reduce(
    (total, session) => total + session.tabs.length,
    0
  );
  elements.sessionStat.textContent = String(state.sessions.length);
  elements.savedTabStat.textContent = String(savedTabCount);
  elements.snoozeStat.textContent = String(state.snoozes.length);
  elements.restoredStat.textContent = String(state.statistics.tabsRestored);
  elements.includePinned.checked = state.settings.includePinned;
  elements.restoreTarget.value = state.settings.restoreTarget;
  renderRetryBanner();
  renderLibrary();
  renderHistory();
}

function describeRestore(response) {
  if (!response.opened && response.skipped && !response.failures) {
    return `Those tabs are already open in the current window.${
      response.warningMessage ? ` ${response.warningMessage}` : ""
    }`;
  }
  if (!response.opened && response.failures) {
    throw new Error(response.firstError || "The browser could not restore those tabs.");
  }

  const notes = [];
  if (response.skipped) {
    notes.push(`${pluralize(response.skipped, "duplicate")} skipped`);
  }
  if (response.failures) {
    notes.push(`${pluralize(response.failures, "tab")} failed`);
  }
  if (response.groupFailures) {
    notes.push(`${pluralize(response.groupFailures, "group")} could not be rebuilt`);
  }
  if (response.warningMessage) {
    notes.push(response.warningMessage);
  }
  const additionalWarnings =
    (response.warnings ?? 0) - (response.warningMessage ? 1 : 0);
  if (additionalWarnings > 0) {
    notes.push(pluralize(additionalWarnings, "additional restore warning"));
  }
  return `Restored ${pluralize(response.opened, "tab")}${
    notes.length ? `; ${notes.join(", ")}` : ""
  }.`;
}

elements.searchInput.addEventListener("input", renderLibrary);
elements.filterSelect.addEventListener("change", renderLibrary);

elements.includePinned.addEventListener("change", () => {
  const includePinned = elements.includePinned.checked;
  void runAction(async () => {
    await sendCommand({ type: "update-settings", includePinned });
    return includePinned
      ? "Pinned tabs will be included in new sessions."
      : "Pinned tabs will stay outside new sessions.";
  });
});

elements.restoreTarget.addEventListener("change", () => {
  const restoreTarget = elements.restoreTarget.value;
  void runAction(async () => {
    await sendCommand({ type: "update-settings", restoreTarget });
    return restoreTarget === "new"
      ? "Sessions will restore into a new window."
      : "Sessions will restore into the current window.";
  });
});

elements.clearHistoryButton.addEventListener("click", () => {
  if (
    !window.confirm(
      "Clear all activity history and reset the lightweight counters? Saved sessions and snoozes will remain."
    )
  ) {
    return;
  }

  void runAction(async () => {
    const response = await sendCommand({ type: "clear-history" });
    return `Cleared ${pluralize(response.removedCount, "activity event")}.`;
  });
});

elements.clearSessionsButton.addEventListener("click", () => {
  if (!state.sessions.length) {
    showToast("There are no saved sessions to delete.");
    return;
  }

  if (
    !window.confirm(
      `Permanently delete all ${state.sessions.length} saved sessions? Snoozed tabs will remain. This cannot be undone.`
    )
  ) {
    return;
  }

  void runAction(async () => {
    const response = await sendCommand({ type: "clear-sessions" });
    return `Deleted ${pluralize(response.removedCount, "saved session")}.`;
  });
});

elements.sessionList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  const card = event.target.closest("[data-session-id]");
  if (!button || !card || busy) {
    return;
  }

  const session = state.sessions.find((item) => item.id === card.dataset.sessionId);
  if (!session) {
    showToast("That saved session no longer exists.", true);
    return;
  }

  if (button.dataset.action === "restore-session") {
    void runAction(async () => {
      const response = await sendCommand({
        type: "restore-session",
        sessionId: session.id,
        windowId: currentWindowId
      });
      return describeRestore(response);
    });
    return;
  }

  if (button.dataset.action === "restore-tab") {
    void runAction(async () => {
      const response = await sendCommand({
        type: "restore-session-tab",
        sessionId: button.dataset.sessionId,
        tabId: button.dataset.tabId,
        windowId: currentWindowId
      });
      return describeRestore(response);
    });
    return;
  }

  if (button.dataset.action === "rename-session") {
    const name = window.prompt("Rename this saved session:", session.name);
    if (name === null) {
      return;
    }
    if (!name.trim()) {
      showToast("A session name cannot be empty.", true);
      return;
    }

    void runAction(async () => {
      const response = await sendCommand({
        type: "rename-session",
        sessionId: session.id,
        name
      });
      return `Renamed the session to “${response.session.name}”.`;
    });
    return;
  }

  if (
    button.dataset.action === "delete-session" &&
    window.confirm(
      `Permanently delete “${session.name}” and its ${session.tabs.length} saved tabs?`
    )
  ) {
    void runAction(async () => {
      await sendCommand({ type: "delete-session", sessionId: session.id });
      return `Deleted “${session.name}”.`;
    });
  }
});

elements.snoozeList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  const card = event.target.closest("[data-snooze-id]");
  if (!button || !card || busy) {
    return;
  }

  const snooze = state.snoozes.find((item) => item.id === card.dataset.snoozeId);
  if (!snooze) {
    showToast("That snoozed tab no longer exists.", true);
    return;
  }

  if (button.dataset.action === "restore-snooze") {
    void runAction(async () => {
      const response = await sendCommand({
        type: "restore-snooze",
        snoozeId: snooze.id,
        windowId: currentWindowId
      });
      return describeRestore(response);
    });
    return;
  }

  if (
    button.dataset.action === "delete-snooze" &&
    window.confirm(`Cancel the snooze for “${snooze.tab.title}”?`)
  ) {
    void runAction(async () => {
      const response = await sendCommand({
        type: "delete-snooze",
        snoozeId: snooze.id
      });
      return `Canceled the snooze.${
        response.warningMessage ? ` ${response.warningMessage}` : ""
      }`;
    });
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  const [loadedState, activeTabs] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ active: true, currentWindow: true })
  ]);
  state = loadedState;
  currentWindowId = activeTabs[0]?.windowId;
  render();
  setInterval(() => {
    renderRetryBanner();
    renderLibrary();
  }, 60 * 1000);
}

initialize().catch((error) => {
  console.error("Tab Garden could not initialize its dashboard.", error);
  showToast("Tab Garden could not load. Refresh this page to try again.", true);
});
