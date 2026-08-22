import {
  STATE_KEY,
  createDefaultState,
  createExportData,
  formatBytes,
  getSafeUrl,
  parseImportData,
  queryItems
} from "./lib/core.js";
import {
  extensionApi,
  sendBackgroundRequest
} from "./lib/store.js";
import {
  clearValueIfUnchanged,
  createSingleFlight
} from "./lib/ui.js";

const PAGE_SIZE = 100;
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

const elements = {
  activeSidebarCount: document.querySelector("#sidebar-active-count"),
  pendingError: document.querySelector("#pending-error"),
  pendingErrorMessage: document.querySelector("#pending-error-message"),
  clearError: document.querySelector("#clear-error"),
  composer: document.querySelector("#quick-composer"),
  composerText: document.querySelector("#composer-text"),
  composerTags: document.querySelector("#composer-tags"),
  composerSave: document.querySelector("#composer-save"),
  statActive: document.querySelector("#stat-active"),
  statPinned: document.querySelector("#stat-pinned"),
  statArchived: document.querySelector("#stat-archived"),
  statStorage: document.querySelector("#stat-storage"),
  storageMeterFill: document.querySelector("#storage-meter-fill"),
  storageDescription: document.querySelector("#storage-description"),
  search: document.querySelector("#search"),
  typeFilter: document.querySelector("#type-filter"),
  statusFilter: document.querySelector("#status-filter"),
  sort: document.querySelector("#sort"),
  clearFilters: document.querySelector("#clear-filters"),
  resultCount: document.querySelector("#result-count"),
  selectVisible: document.querySelector("#select-visible"),
  bulkBar: document.querySelector("#bulk-bar"),
  selectedCount: document.querySelector("#selected-count"),
  list: document.querySelector("#capture-list"),
  emptyState: document.querySelector("#empty-state"),
  emptyTitle: document.querySelector("#empty-title"),
  emptyMessage: document.querySelector("#empty-message"),
  emptyAction: document.querySelector("#empty-action"),
  loadMore: document.querySelector("#load-more"),
  pageStatus: document.querySelector("#page-status"),
  settingsForm: document.querySelector("#settings-form"),
  postCapture: document.querySelector("#post-capture"),
  badgeMode: document.querySelector("#badge-mode"),
  defaultTags: document.querySelector("#default-tags"),
  autoArchiveDays: document.querySelector("#auto-archive-days"),
  theme: document.querySelector("#theme"),
  retentionDescription: document.querySelector("#retention-description"),
  exportData: document.querySelector("#export-data"),
  importMode: document.querySelector("#import-mode"),
  chooseImport: document.querySelector("#choose-import"),
  importFile: document.querySelector("#import-file"),
  oldestDescription: document.querySelector("#oldest-description"),
  clearArchive: document.querySelector("#clear-archive"),
  clearAll: document.querySelector("#clear-all"),
  editDialog: document.querySelector("#edit-dialog"),
  editForm: document.querySelector("#edit-form"),
  editDialogTitle: document.querySelector("#edit-dialog-title"),
  editTitle: document.querySelector("#edit-title"),
  editText: document.querySelector("#edit-text"),
  editUrl: document.querySelector("#edit-url"),
  editTags: document.querySelector("#edit-tags"),
  closeEdit: document.querySelector("#close-edit"),
  cancelEdit: document.querySelector("#cancel-edit"),
  saveEdit: document.querySelector("#save-edit")
};

let state = createDefaultState();
let storageInfo = {
  bytesInUse: 0,
  quotaBytes: 10 * 1024 * 1024,
  percentage: 0,
  level: "healthy",
  retention: {
    total: 0,
    active: 0,
    archived: 0,
    pinned: 0,
    oldestCreatedAt: null,
    nextAutoArchiveAt: null
  }
};
let selectedIds = new Set();
let visibleLimit = PAGE_SIZE;
let editingItemId = "";
let refreshTimer = 0;
const runComposerSubmission = createSingleFlight();

function setStatus(message, kind = "") {
  elements.pageStatus.textContent = message;
  elements.pageStatus.dataset.kind = kind;
}

function createElement(tagName, className = "", text = "") {
  const element = document.createElement(tagName);
  if (className) {
    element.className = className;
  }
  if (text) {
    element.textContent = text;
  }
  return element;
}

function createButton(label, className, onClick, title = "") {
  const button = createElement("button", className, label);
  button.type = "button";
  if (title) {
    button.title = title;
  }
  button.addEventListener("click", onClick);
  return button;
}

function formatDate(timestamp, options = {}) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return "Unknown date";
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: options.dateStyle || "medium",
    timeStyle: options.timeStyle || "short"
  }).format(date);
}

function getItemTitle(item) {
  const firstLine = item.text.split("\n").find(Boolean) || "Untitled capture";
  const title = item.title || firstLine;
  return title.length > 110 ? `${title.slice(0, 109)}...` : title;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || "system";
}

function applySnapshot(snapshot) {
  state = snapshot.state;
  storageInfo = snapshot.storageInfo;
  selectedIds = new Set(
    [...selectedIds].filter((id) => state.items.some((item) => item.id === id))
  );
  applyTheme(state.settings.theme);
  renderError();
  renderStats();
  renderSettings();
  renderList();
}

async function refreshState({ quiet = false } = {}) {
  try {
    applySnapshot(await sendBackgroundRequest("GET_STATE"));
    if (!quiet) {
      setStatus("");
    }
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function renderError() {
  const error = state.pendingError;
  elements.pendingError.hidden = !error;
  elements.pendingErrorMessage.textContent = error
    ? `${error.message} (${error.source}, ${formatDate(error.createdAt)})`
    : "";
}

function renderStats() {
  const retention = storageInfo.retention;
  elements.activeSidebarCount.textContent = String(retention.active);
  elements.statActive.textContent = String(retention.active);
  elements.statPinned.textContent = String(retention.pinned);
  elements.statArchived.textContent = String(retention.archived);
  elements.statStorage.textContent = formatBytes(storageInfo.bytesInUse);
  elements.storageMeterFill.style.width = `${Math.min(
    storageInfo.percentage,
    100
  )}%`;
  elements.storageMeterFill.style.background =
    storageInfo.level === "blocked" || storageInfo.level === "critical"
      ? "var(--danger)"
      : storageInfo.level === "warning"
        ? "var(--warning)"
        : "var(--teal)";
  const usage = `${storageInfo.percentage}% of ${formatBytes(
    storageInfo.quotaBytes
  )} used`;
  const storageGuidance = {
    blocked: "Capture growth is paused; export or delete items.",
    critical: "Export or delete items before capture growth pauses.",
    warning: "Storage is filling up; consider exporting a backup."
  };
  elements.storageDescription.textContent = storageGuidance[storageInfo.level]
    ? `${usage}. ${storageGuidance[storageInfo.level]}`
    : usage;
  elements.storageDescription.style.color =
    storageInfo.level === "blocked" || storageInfo.level === "critical"
      ? "var(--danger)"
      : storageInfo.level === "warning"
        ? "var(--warning)"
        : "";

  if (retention.oldestCreatedAt) {
    elements.oldestDescription.textContent = `Your oldest capture is from ${formatDate(
      retention.oldestCreatedAt,
      { dateStyle: "long", timeStyle: undefined }
    )}. ${retention.archived} archived item${
      retention.archived === 1 ? "" : "s"
    } can be cleared without touching the inbox.`;
  } else {
    elements.oldestDescription.textContent = "No captures stored yet.";
  }
}

function renderSettings() {
  const settings = state.settings;
  elements.postCapture.value = settings.postCapture;
  elements.badgeMode.value = settings.badgeMode;
  elements.defaultTags.value = settings.defaultTags.join(", ");
  elements.autoArchiveDays.value = String(settings.autoArchiveDays);
  elements.theme.value = settings.theme;
  elements.composerTags.placeholder = settings.defaultTags.length
    ? `Defaults: ${settings.defaultTags.join(", ")}`
    : "optional, comma separated";

  if (!settings.autoArchiveDays) {
    elements.retentionDescription.textContent = "Auto-archive is off.";
  } else if (storageInfo.retention.nextAutoArchiveAt) {
    elements.retentionDescription.textContent = `Next automatic archive check: ${formatDate(
      storageInfo.retention.nextAutoArchiveAt
    )}.`;
  } else {
    elements.retentionDescription.textContent = `Unpinned captures archive after ${settings.autoArchiveDays} days.`;
  }
}

function getQueryOptions() {
  return {
    query: elements.search.value,
    type: elements.typeFilter.value,
    status: elements.statusFilter.value,
    sort: elements.sort.value
  };
}

function openSource(item) {
  const url = getSafeUrl(item.url);
  if (!url) {
    setStatus("This capture does not have a safe source URL.", "error");
    return;
  }
  void extensionApi.tabs
    .create({ url })
    .catch((error) => setStatus(error.message, "error"));
}

async function copyItem(item) {
  const parts = [];
  if (item.title) {
    parts.push(item.title);
  }
  parts.push(item.text);
  if (item.url && item.url !== item.text) {
    parts.push(item.url);
  }
  if (item.tags.length) {
    parts.push(item.tags.map((tag) => `#${tag}`).join(" "));
  }

  try {
    await navigator.clipboard.writeText(parts.filter(Boolean).join("\n\n"));
    setStatus("Copied capture to the clipboard.", "success");
  } catch (error) {
    setStatus(`Could not copy: ${error.message}`, "error");
  }
}

function openEditor(item) {
  editingItemId = item.id;
  elements.editDialogTitle.textContent = `Edit ${item.type}`;
  elements.editTitle.value = item.title;
  elements.editText.value = item.text;
  elements.editUrl.value = item.url;
  elements.editTags.value = item.tags.join(", ");
  elements.editUrl.required = ["link", "page"].includes(item.type);
  elements.editDialog.showModal();
  elements.editText.focus();
}

async function updateOne(itemId, changes, successMessage) {
  try {
    const snapshot = await sendBackgroundRequest("UPDATE_ITEM", {
      itemId,
      changes
    });
    applySnapshot(snapshot);
    setStatus(successMessage, "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function deleteOne(item) {
  if (
    !window.confirm(
      `Delete "${getItemTitle(item)}"? This cannot be undone unless you exported a backup.`
    )
  ) {
    return;
  }

  try {
    const snapshot = await sendBackgroundRequest("DELETE_ITEMS", {
      itemIds: [item.id]
    });
    applySnapshot(snapshot);
    setStatus("Capture deleted.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function createTagButton(tag) {
  const button = createElement("button", "tag", `#${tag}`);
  button.type = "button";
  button.title = `Search for tag ${tag}`;
  button.addEventListener("click", () => {
    elements.search.value = tag;
    elements.statusFilter.value = "all";
    visibleLimit = PAGE_SIZE;
    renderList();
    elements.search.focus();
  });
  return button;
}

function createCaptureCard(item) {
  const article = createElement(
    "article",
    selectedIds.has(item.id)
      ? "capture-card capture-card--selected"
      : "capture-card"
  );
  article.dataset.itemId = item.id;

  const checkWrapper = createElement("label", "capture-card__check");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selectedIds.has(item.id);
  checkbox.setAttribute("aria-label", `Select ${getItemTitle(item)}`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) {
      selectedIds.add(item.id);
    } else {
      selectedIds.delete(item.id);
    }
    renderList();
  });
  checkWrapper.append(checkbox);

  const content = createElement("div", "capture-card__content");
  const header = createElement("div", "capture-card__header");
  const titleBlock = createElement("div", "capture-card__title");
  const typeLine = createElement("div", "type-line");
  typeLine.append(createElement("span", "type-badge", item.type));
  if (item.pinned) {
    typeLine.append(createElement("span", "state-badge", "Pinned"));
  }
  if (item.archived) {
    typeLine.append(createElement("span", "state-badge", "Archived"));
  }
  titleBlock.append(typeLine);
  titleBlock.append(createElement("h3", "", getItemTitle(item)));
  const dateText =
    item.updatedAt > item.createdAt
      ? `Created ${formatDate(item.createdAt)} · edited ${formatDate(item.updatedAt)}`
      : `Captured ${formatDate(item.createdAt)}`;
  titleBlock.append(createElement("p", "", dateText));
  header.append(titleBlock);

  const quickActions = createElement("div", "capture-actions");
  quickActions.append(
    createButton(
      item.pinned ? "Unpin" : "Pin",
      "button button--small",
      () =>
        void updateOne(
          item.id,
          { pinned: !item.pinned },
          item.pinned ? "Capture unpinned." : "Capture pinned."
        )
    )
  );
  quickActions.append(
    createButton(
      item.archived ? "Unarchive" : "Archive",
      "button button--small",
      () =>
        void updateOne(
          item.id,
          { archived: !item.archived },
          item.archived ? "Capture returned to inbox." : "Capture archived."
        )
    )
  );
  header.append(quickActions);
  content.append(header);

  content.append(createElement("p", "capture-card__text", item.text));

  if (item.url) {
    const source = createElement("div", "capture-source");
    source.append(createElement("strong", "", "Source"));
    const link = createElement("a", "", item.url);
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noreferrer noopener";
    source.append(link);
    content.append(source);
  }

  if (item.selectionContext) {
    const details = createElement("details", "context-details");
    details.append(
      createElement(
        "summary",
        "",
        item.type === "selection" ? "Selection context" : "Source context"
      )
    );
    const contextText = [
      item.selectionContext.before,
      item.text,
      item.selectionContext.after
    ]
      .filter(Boolean)
      .join(" ");
    details.append(createElement("p", "", contextText));
    if (
      item.selectionContext.pageUrl &&
      item.selectionContext.pageUrl !== item.url
    ) {
      const contextLink = createElement(
        "a",
        "",
        item.selectionContext.pageTitle || item.selectionContext.pageUrl
      );
      contextLink.href = item.selectionContext.pageUrl;
      contextLink.target = "_blank";
      contextLink.rel = "noreferrer noopener";
      details.append(contextLink);
    }
    content.append(details);
  }

  if (item.tags.length) {
    const tags = createElement("div", "capture-tags");
    for (const tag of item.tags) {
      tags.append(createTagButton(tag));
    }
    content.append(tags);
  }

  const actions = createElement("div", "capture-actions");
  actions.append(
    createButton("Edit", "button button--ghost button--small", () =>
      openEditor(item)
    ),
    createButton("Copy", "button button--ghost button--small", () =>
      void copyItem(item)
    )
  );
  if (item.url) {
    actions.append(
      createButton("Open source", "button button--ghost button--small", () =>
        openSource(item)
      )
    );
  }
  actions.append(
    createButton("Delete", "button button--danger button--small", () =>
      void deleteOne(item)
    )
  );
  content.append(actions);

  article.append(checkWrapper, content);
  return article;
}

function renderBulkBar(renderedItems) {
  const count = selectedIds.size;
  elements.bulkBar.hidden = count === 0;
  elements.selectedCount.textContent = `${count} selected`;
  const visibleIds = renderedItems.map((item) => item.id);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  elements.selectVisible.textContent = allVisibleSelected
    ? "Deselect visible"
    : "Select visible";
  elements.selectVisible.dataset.allSelected = String(allVisibleSelected);
}

function renderList() {
  const queriedItems = queryItems(state.items, getQueryOptions());
  const renderedItems = queriedItems.slice(0, visibleLimit);
  const fragment = document.createDocumentFragment();
  for (const item of renderedItems) {
    fragment.append(createCaptureCard(item));
  }
  elements.list.replaceChildren(fragment);

  elements.resultCount.textContent = `${queriedItems.length} capture${
    queriedItems.length === 1 ? "" : "s"
  }`;
  elements.loadMore.hidden = queriedItems.length <= renderedItems.length;
  elements.loadMore.textContent = `Show ${Math.min(
    PAGE_SIZE,
    queriedItems.length - renderedItems.length
  )} more`;

  const hasNoItems = state.items.length === 0;
  const hasNoResults = !hasNoItems && queriedItems.length === 0;
  elements.emptyState.hidden = !(hasNoItems || hasNoResults);
  elements.emptyTitle.textContent = hasNoItems
    ? "Your inbox is clear"
    : "No captures match";
  elements.emptyMessage.textContent = hasNoItems
    ? "Capture a thought above, use the popup, or right-click selected text."
    : "Try another search, type, status, or sort combination.";
  elements.emptyAction.textContent = hasNoItems ? "Write a note" : "Reset filters";
  elements.emptyAction.dataset.action = hasNoItems ? "compose" : "reset";

  renderBulkBar(renderedItems);
}

elements.composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  const textValue = elements.composerText.value;
  const tagsValue = elements.composerTags.value;
  const text = textValue.trim();
  if (!text) {
    setStatus("Write something before saving.", "error");
    elements.composerText.focus();
    return;
  }

  try {
    const submission = await runComposerSubmission(async () => {
      elements.composerSave.disabled = true;
      try {
        return await sendBackgroundRequest("CREATE_ITEM", {
          item: {
            type: "note",
            text,
            tags: tagsValue
          }
        });
      } finally {
        elements.composerSave.disabled = false;
      }
    });
    if (!submission.accepted) {
      return;
    }

    const textCleared = clearValueIfUnchanged(
      elements.composerText,
      textValue
    );
    const tagsCleared = clearValueIfUnchanged(
      elements.composerTags,
      tagsValue
    );
    applySnapshot(submission.value);
    setStatus(
      textCleared && tagsCleared
        ? "Note saved."
        : "Note saved. Your newer draft is still here.",
      "success"
    );
    elements.composerText.focus();
  } catch (error) {
    setStatus(error.message, "error");
  }
});

for (const control of [
  elements.search,
  elements.typeFilter,
  elements.statusFilter,
  elements.sort
]) {
  control.addEventListener(control === elements.search ? "input" : "change", () => {
    visibleLimit = PAGE_SIZE;
    renderList();
  });
}

elements.clearFilters.addEventListener("click", () => {
  elements.search.value = "";
  elements.typeFilter.value = "all";
  elements.statusFilter.value = "inbox";
  elements.sort.value = "newest";
  visibleLimit = PAGE_SIZE;
  renderList();
});

elements.emptyAction.addEventListener("click", () => {
  if (elements.emptyAction.dataset.action === "reset") {
    elements.clearFilters.click();
  } else {
    elements.composerText.focus();
    elements.composerText.scrollIntoView({ behavior: "smooth", block: "center" });
  }
});

elements.loadMore.addEventListener("click", () => {
  visibleLimit += PAGE_SIZE;
  renderList();
});

elements.selectVisible.addEventListener("click", () => {
  const renderedItems = queryItems(state.items, getQueryOptions()).slice(
    0,
    visibleLimit
  );
  const allSelected = elements.selectVisible.dataset.allSelected === "true";
  for (const item of renderedItems) {
    if (allSelected) {
      selectedIds.delete(item.id);
    } else {
      selectedIds.add(item.id);
    }
  }
  renderList();
});

document.querySelectorAll("[data-bulk-action]").forEach((button) => {
  button.addEventListener("click", async () => {
    const action = button.dataset.bulkAction;
    const itemIds = [...selectedIds];
    if (!itemIds.length) {
      return;
    }

    const label = action === "delete" ? "delete" : action;
    if (
      !window.confirm(
        `${label[0].toUpperCase()}${label.slice(1)} ${itemIds.length} selected capture${
          itemIds.length === 1 ? "" : "s"
        }?`
      )
    ) {
      return;
    }

    try {
      const snapshot =
        action === "delete"
          ? await sendBackgroundRequest("DELETE_ITEMS", { itemIds })
          : await sendBackgroundRequest("BULK_UPDATE", { itemIds, action });
      selectedIds.clear();
      applySnapshot(snapshot);
      setStatus(
        `${itemIds.length} capture${itemIds.length === 1 ? "" : "s"} updated.`,
        "success"
      );
    } catch (error) {
      setStatus(error.message, "error");
    }
  });
});

elements.editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.saveEdit.disabled = true;
  try {
    const snapshot = await sendBackgroundRequest("UPDATE_ITEM", {
      itemId: editingItemId,
      changes: {
        title: elements.editTitle.value,
        text: elements.editText.value,
        url: elements.editUrl.value,
        tags: elements.editTags.value
      }
    });
    elements.editDialog.close();
    editingItemId = "";
    applySnapshot(snapshot);
    setStatus("Capture updated.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    elements.saveEdit.disabled = false;
  }
});

for (const button of [elements.closeEdit, elements.cancelEdit]) {
  button.addEventListener("click", () => {
    elements.editDialog.close();
    editingItemId = "";
  });
}

elements.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const snapshot = await sendBackgroundRequest("UPDATE_SETTINGS", {
      settings: {
        postCapture: elements.postCapture.value,
        badgeMode: elements.badgeMode.value,
        defaultTags: elements.defaultTags.value,
        autoArchiveDays: Number(elements.autoArchiveDays.value),
        theme: elements.theme.value
      }
    });
    applySnapshot(snapshot);
    setStatus("Settings saved.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

elements.theme.addEventListener("change", () => {
  applyTheme(elements.theme.value);
});

elements.clearError.addEventListener("click", async () => {
  try {
    applySnapshot(await sendBackgroundRequest("CLEAR_ERROR"));
    setStatus("Error state cleared.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

elements.exportData.addEventListener("click", () => {
  try {
    const data = createExportData(state);
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], {
      type: "application/json"
    });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `quick-capture-${new Date()
      .toISOString()
      .slice(0, 10)}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
    setStatus("JSON backup exported.", "success");
  } catch (error) {
    setStatus(`Export failed: ${error.message}`, "error");
  }
});

elements.chooseImport.addEventListener("click", () => {
  elements.importFile.click();
});

elements.importFile.addEventListener("change", async () => {
  const [file] = elements.importFile.files;
  if (!file) {
    return;
  }

  try {
    if (file.size > MAX_IMPORT_BYTES) {
      throw new Error("That import is larger than the 20 MB safety limit.");
    }
    const rawData = await file.text();
    const preview = parseImportData(rawData);
    const mode = elements.importMode.value;
    const message =
      mode === "replace"
        ? `Replace the current inbox with ${preview.items.length} valid capture${
            preview.items.length === 1 ? "" : "s"
          }? This removes current items.`
        : `Merge ${preview.items.length} valid capture${
            preview.items.length === 1 ? "" : "s"
          } into this inbox?`;

    if (!window.confirm(message)) {
      return;
    }

    const snapshot = await sendBackgroundRequest("IMPORT_DATA", {
      data: rawData,
      mode
    });
    selectedIds.clear();
    applySnapshot(snapshot);
    const rejected = snapshot.result.rejectedCount;
    setStatus(
      `${snapshot.result.addedCount} capture${
        snapshot.result.addedCount === 1 ? "" : "s"
      } imported${rejected ? `; ${rejected} item${rejected === 1 ? "" : "s"} skipped by validation or limits` : ""}.`,
      rejected ? "warning" : "success"
    );
  } catch (error) {
    setStatus(`Import failed: ${error.message}`, "error");
  } finally {
    elements.importFile.value = "";
  }
});

async function clearItems(scope) {
  const description =
    scope === "archive"
      ? "permanently delete every archived capture"
      : "permanently delete every capture and clear the inbox";
  if (
    !window.confirm(
      `This will ${description}. Export a backup first if you may need them. Continue?`
    )
  ) {
    return;
  }

  try {
    const snapshot = await sendBackgroundRequest("CLEAR_ITEMS", { scope });
    selectedIds.clear();
    applySnapshot(snapshot);
    setStatus(
      `${snapshot.result.deletedCount} capture${
        snapshot.result.deletedCount === 1 ? "" : "s"
      } deleted.`,
      "success"
    );
  } catch (error) {
    setStatus(error.message, "error");
  }
}

elements.clearArchive.addEventListener("click", () => {
  void clearItems("archive");
});

elements.clearAll.addEventListener("click", () => {
  void clearItems("all");
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  const isTyping =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;

  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    if (elements.editDialog.open) {
      event.preventDefault();
      elements.editForm.requestSubmit();
    } else if (document.activeElement === elements.composerText) {
      event.preventDefault();
      elements.composer.requestSubmit();
    }
  } else if (!isTyping && event.key === "/") {
    event.preventDefault();
    elements.search.focus();
  } else if (!isTyping && event.key.toLocaleLowerCase() === "n") {
    event.preventDefault();
    elements.composerText.focus();
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STATE_KEY]) {
    return;
  }
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    void refreshState({ quiet: true });
  }, 80);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    void refreshState({ quiet: true });
  }
});

void refreshState();
