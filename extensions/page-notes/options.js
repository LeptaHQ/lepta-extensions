import {
  CATEGORIES,
  COLORS,
  MAX_STATE_BYTES,
  STATE_KEY,
  filterAndSortEntries,
  formatBytes,
  getStoragePercent,
  sanitizeState
} from "./lib/core.js";
import {
  extensionApi,
  getStorageUsage,
  loadState,
  requestCommand
} from "./lib/storage.js";

const COLOR_VALUES = {
  amber: "#f0b53a",
  cobalt: "#2859bc",
  rose: "#d9657a",
  mint: "#4eaf90"
};

const RESOLUTION_COPY = {
  "text-not-found": "The saved text no longer appears in the readable page text.",
  "context-changed": "The text remains, but its surrounding context changed.",
  "ambiguous-context": "More than one location has the same text and context.",
  "ambiguous-text": "More than one location could match this saved selection.",
  "invalid-anchor": "The stored text anchor is incomplete.",
  "range-unavailable": "The matching text cannot be represented as a safe page range.",
  "excluded-content-boundary":
    "The match crosses editable, code, or other excluded page content.",
  "page-too-large": "The match falls beyond the extension's page-processing limit.",
  "too-many-matches": "The same text appears too many times to anchor safely.",
  "too-many-rectangles":
    "The selection spans too many visual lines to render safely.",
  "varies-by-document":
    "Open copies of this URL have different content, so Page Notes will not choose one global result."
};

const elements = {
  noteCount: document.querySelector("#noteCount"),
  highlightCount: document.querySelector("#highlightCount"),
  unresolvedCount: document.querySelector("#unresolvedCount"),
  markerToggle: document.querySelector("#markerToggle"),
  storagePercent: document.querySelector("#storagePercent"),
  storageBar: document.querySelector("#storageBar"),
  storageUsage: document.querySelector("#storageUsage"),
  exportButton: document.querySelector("#exportButton"),
  importButton: document.querySelector("#importButton"),
  importInput: document.querySelector("#importInput"),
  clearButton: document.querySelector("#clearButton"),
  searchInput: document.querySelector("#searchInput"),
  scopeFilter: document.querySelector("#scopeFilter"),
  pinnedFilter: document.querySelector("#pinnedFilter"),
  unresolvedFilter: document.querySelector("#unresolvedFilter"),
  sortSelect: document.querySelector("#sortSelect"),
  errorBanner: document.querySelector("#errorBanner"),
  resultHeading: document.querySelector("#resultHeading"),
  resultCount: document.querySelector("#resultCount"),
  entryIndex: document.querySelector("#entryIndex"),
  indexEmpty: document.querySelector("#indexEmpty"),
  emptyTitle: document.querySelector("#emptyTitle"),
  emptyCopy: document.querySelector("#emptyCopy"),
  detailPlaceholder: document.querySelector("#detailPlaceholder"),
  detailForm: document.querySelector("#detailForm"),
  detailKind: document.querySelector("#detailKind"),
  detailTitle: document.querySelector("#detailTitle"),
  detailSource: document.querySelector("#detailSource"),
  detailPinButton: document.querySelector("#detailPinButton"),
  detailPinLabel: document.querySelector("#detailPinLabel"),
  detailDeleteButton: document.querySelector("#detailDeleteButton"),
  detailTextLabel: document.querySelector("#detailTextLabel"),
  detailText: document.querySelector("#detailText"),
  resolutionCard: document.querySelector("#resolutionCard"),
  resolutionTitle: document.querySelector("#resolutionTitle"),
  resolutionCopy: document.querySelector("#resolutionCopy"),
  detailScope: document.querySelector("#detailScope"),
  detailCategory: document.querySelector("#detailCategory"),
  detailColor: document.querySelector("#detailColor"),
  detailTags: document.querySelector("#detailTags"),
  createdAt: document.querySelector("#createdAt"),
  updatedAt: document.querySelector("#updatedAt"),
  saveDetailButton: document.querySelector("#saveDetailButton"),
  clearDialog: document.querySelector("#clearDialog"),
  confirmClearButton: document.querySelector("#confirmClearButton"),
  toast: document.querySelector("#toast")
};

let state;
let resolutionSnapshot = {};
let selectedId = null;
let detailDirty = false;
let toastTimer;
let storageRefreshTimer;

function populateMetadataControls() {
  elements.detailCategory.replaceChildren(
    ...CATEGORIES.map((category) => {
      const option = document.createElement("option");
      option.value = category.id;
      option.textContent = category.label;
      return option;
    })
  );
  elements.detailColor.replaceChildren(
    ...COLORS.map((color) => {
      const option = document.createElement("option");
      option.value = color.id;
      option.textContent = color.label;
      return option;
    })
  );
}

function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", isError);
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 3_000);
}

function showError(message = "") {
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.toggle("hidden", !message);
}

function formatDate(timestamp, includeTime = false) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(includeTime
      ? {
          hour: "numeric",
          minute: "2-digit"
        }
      : {})
  }).format(new Date(timestamp));
}

function formatRelativeDate(timestamp) {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) {
    return "now";
  }
  if (elapsed < 60 * 60_000) {
    return `${Math.floor(elapsed / 60_000)}m`;
  }
  if (elapsed < 24 * 60 * 60_000) {
    return `${Math.floor(elapsed / (60 * 60_000))}h`;
  }
  if (elapsed < 7 * 24 * 60 * 60_000) {
    return `${Math.floor(elapsed / (24 * 60 * 60_000))}d`;
  }
  return formatDate(timestamp);
}

function getFilteredEntries() {
  return filterAndSortEntries(state.entries.map(createDisplayEntry), {
    query: elements.searchInput.value,
    scope: elements.scopeFilter.value,
    pinnedOnly: elements.pinnedFilter.checked,
    unresolvedOnly: elements.unresolvedFilter.checked,
    sort: elements.sortSelect.value
  });
}

function getEffectiveResolution(entry) {
  return entry.kind === "highlight"
    ? resolutionSnapshot[entry.id] ?? entry.resolution
    : null;
}

function createDisplayEntry(entry) {
  return entry.kind === "highlight"
    ? {
        ...entry,
        resolution: getEffectiveResolution(entry)
      }
    : entry;
}

function createIndexEntry(entry) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "index-entry";
  button.classList.toggle("selected", entry.id === selectedId);
  button.dataset.entryId = entry.id;
  button.style.setProperty("--entry-color", COLOR_VALUES[entry.color]);

  const color = document.createElement("span");
  color.className = "index-color";
  color.setAttribute("aria-hidden", "true");

  const copy = document.createElement("span");
  copy.className = "index-copy";

  const topline = document.createElement("span");
  topline.className = "index-topline";
  const kind = document.createElement("span");
  kind.className = "index-kind";
  const unresolved =
    entry.kind === "highlight" &&
    entry.resolution?.status === "unresolved";
  kind.classList.toggle("unresolved", unresolved);
  kind.textContent = `${entry.pinned ? "⌖ " : ""}${
    entry.kind === "highlight"
      ? unresolved
        ? "Highlight · review"
        : "Highlight"
      : entry.scope === "site"
        ? "Site note"
        : "Page note"
  }`;
  const time = document.createElement("time");
  time.dateTime = new Date(entry.updatedAt).toISOString();
  time.textContent = formatRelativeDate(entry.updatedAt);
  topline.append(kind, time);

  const text = document.createElement("strong");
  text.textContent = entry.text.replace(/\s+/g, " ");

  const meta = document.createElement("span");
  meta.className = "index-meta";
  const site = document.createElement("span");
  site.textContent = entry.hostname;
  site.title = entry.title;
  const category = document.createElement("span");
  category.textContent = entry.category;
  meta.append(site, category);

  copy.append(topline, text, meta);
  if (entry.tags.length) {
    const tags = document.createElement("span");
    tags.className = "index-tags";
    for (const entryTag of entry.tags.slice(0, 3)) {
      const tag = document.createElement("span");
      tag.textContent = entryTag;
      tags.append(tag);
    }
    copy.append(tags);
  }

  button.append(color, copy);
  return button;
}

function renderStats() {
  const notes = state.entries.filter((entry) => entry.kind === "note").length;
  const highlights = state.entries.length - notes;
  const unresolved = state.entries.map(createDisplayEntry).filter(
    (entry) =>
      entry.kind === "highlight" &&
      entry.resolution?.status === "unresolved"
  ).length;

  elements.noteCount.textContent = String(notes);
  elements.highlightCount.textContent = String(highlights);
  elements.unresolvedCount.textContent = String(unresolved);
  elements.markerToggle.checked = state.settings.showMarker;
}

function renderIndex({ preserveDirty = true } = {}) {
  const entries = getFilteredEntries();
  let selectionRemoved = false;
  if (selectedId && !state.entries.some((entry) => entry.id === selectedId)) {
    selectedId = null;
    selectionRemoved = true;
    detailDirty = false;
  }
  if (
    selectedId &&
    !detailDirty &&
    !entries.some((entry) => entry.id === selectedId)
  ) {
    selectedId = entries[0]?.id ?? null;
  }
  if (!selectedId && entries.length) {
    selectedId = entries[0].id;
  }

  elements.resultCount.textContent = `${entries.length} ${
    entries.length === 1 ? "result" : "results"
  }`;
  const hasFilters =
    elements.searchInput.value.trim() ||
    elements.scopeFilter.value !== "all" ||
    elements.pinnedFilter.checked ||
    elements.unresolvedFilter.checked;
  elements.resultHeading.textContent = hasFilters ? "Filtered entries" : "All entries";
  elements.entryIndex.replaceChildren(...entries.map(createIndexEntry));
  elements.entryIndex.classList.toggle("hidden", entries.length === 0);
  elements.indexEmpty.classList.toggle("hidden", entries.length !== 0);

  if (!state.entries.length) {
    elements.emptyTitle.textContent = "The notebook is open.";
    elements.emptyCopy.textContent =
      "Add a note from the toolbar popup or highlight selected page text.";
  } else if (!entries.length) {
    elements.emptyTitle.textContent = "No entries match.";
    elements.emptyCopy.textContent =
      "Try a broader search or turn off one of the filters.";
  }

  if (selectionRemoved || !preserveDirty || !detailDirty) {
    renderDetail();
  }
}

function renderResolution(entry) {
  if (entry.kind !== "highlight") {
    elements.resolutionCard.classList.add("hidden");
    return;
  }

  const resolution = getEffectiveResolution(entry);
  const resolved = resolution?.status === "resolved";
  const pending = resolution?.status === "pending";
  elements.resolutionCard.classList.remove("hidden");
  elements.resolutionCard.classList.toggle("resolved", resolved);
  elements.resolutionTitle.textContent = pending
    ? "Waiting for an open page"
    : resolved
      ? "Highlight anchored"
      : "Highlight needs review";
  elements.resolutionCopy.textContent = pending
    ? "Open the source page to check this highlight in that document."
    : resolved
      ? "The exact saved text and its surrounding context match an open copy of this page."
      : RESOLUTION_COPY[resolution?.reason] ||
        "Page Notes could not find one unambiguous place for this text.";
  elements.resolutionCard.querySelector(".resolution-icon").textContent =
    resolved ? "✓" : pending ? "·" : "!";
}

function renderDetail() {
  const entry = state.entries.find((candidate) => candidate.id === selectedId);
  elements.detailPlaceholder.classList.toggle("hidden", Boolean(entry));
  elements.detailForm.classList.toggle("hidden", !entry);
  if (!entry) {
    detailDirty = false;
    return;
  }

  const unresolved =
    entry.kind === "highlight" &&
    getEffectiveResolution(entry)?.status === "unresolved";
  elements.detailForm.style.setProperty(
    "--entry-color",
    COLOR_VALUES[entry.color]
  );
  elements.detailKind.textContent =
    entry.kind === "highlight"
      ? unresolved
        ? "Highlight · unresolved"
        : "Highlight"
      : entry.scope === "site"
        ? "Whole-site note"
        : "Exact-page note";
  elements.detailKind.classList.toggle("unresolved", unresolved);
  elements.detailTitle.textContent = entry.title;
  elements.detailSource.href = entry.url;
  elements.detailSource.textContent = entry.url;
  elements.detailSource.title = `Open ${entry.url}`;
  elements.detailPinButton.setAttribute("aria-pressed", String(entry.pinned));
  elements.detailPinLabel.textContent = entry.pinned ? "Pinned" : "Pin";
  elements.detailTextLabel.textContent =
    entry.kind === "highlight" ? "Saved selection" : "Note";
  elements.detailText.value = entry.text;
  elements.detailText.readOnly = entry.kind === "highlight";
  elements.detailText.maxLength =
    entry.kind === "highlight" ? entry.text.length : 8_000;
  elements.detailScope.value = entry.scope;
  elements.detailScope.disabled = entry.kind === "highlight";
  elements.detailCategory.value = entry.category;
  elements.detailColor.value = entry.color;
  elements.detailTags.value = entry.tags.join(", ");
  elements.createdAt.textContent = `Created ${formatDate(entry.createdAt, true)}`;
  elements.updatedAt.textContent = `Updated ${formatDate(entry.updatedAt, true)}`;
  renderResolution(entry);
  detailDirty = false;
  elements.saveDetailButton.disabled = true;
}

function markDetailDirty() {
  detailDirty = true;
  elements.saveDetailButton.disabled = false;
  showError();
}

async function refreshStorageUsage() {
  const bytes = await getStorageUsage();
  const percent = getStoragePercent(bytes);
  elements.storagePercent.textContent = `${percent}%`;
  elements.storageBar.style.width = `${percent}%`;
  elements.storageUsage.textContent = `${formatBytes(bytes)} of ${formatBytes(
    MAX_STATE_BYTES
  )}`;
}

async function refreshResolutionSnapshot() {
  const response = await requestCommand("get-resolution-snapshot");
  resolutionSnapshot = response.resolutions ?? {};
}

async function refreshAll({ preserveDirty = false } = {}) {
  [state] = await Promise.all([
    loadState(),
    refreshResolutionSnapshot()
  ]);
  renderStats();
  renderIndex({ preserveDirty });
  await refreshStorageUsage();
}

async function saveDetail() {
  const entry = state.entries.find((candidate) => candidate.id === selectedId);
  if (!entry) {
    throw new Error("That entry no longer exists.");
  }

  const nextEntry = {
    ...entry,
    text: entry.kind === "note" ? elements.detailText.value : entry.text,
    scope: entry.kind === "note" ? elements.detailScope.value : "page",
    category: elements.detailCategory.value,
    color: elements.detailColor.value,
    tags: elements.detailTags.value,
    pinned: elements.detailPinButton.getAttribute("aria-pressed") === "true"
  };

  elements.saveDetailButton.disabled = true;
  elements.saveDetailButton.textContent = "Saving…";
  try {
    await requestCommand("upsert-entry", { entry: nextEntry });
    detailDirty = false;
    await refreshAll();
    showToast("Entry updated.");
  } finally {
    elements.saveDetailButton.textContent = "Save changes";
    elements.saveDetailButton.disabled = !detailDirty;
  }
}

async function deleteSelectedEntry() {
  const entry = state.entries.find((candidate) => candidate.id === selectedId);
  if (!entry) {
    throw new Error("That entry no longer exists.");
  }
  if (!window.confirm(`Delete this ${entry.kind}? This cannot be undone.`)) {
    return;
  }

  await requestCommand("delete-entry", { entryId: entry.id });
  selectedId = null;
  detailDirty = false;
  await refreshAll();
  showToast(`${entry.kind === "note" ? "Note" : "Highlight"} deleted.`);
}

function createExport() {
  if (detailDirty) {
    throw new Error("Save or discard the open changes before exporting.");
  }

  const payload = {
    format: "page-notes-export",
    exportVersion: 1,
    exportedAt: new Date().toISOString(),
    state
  };
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const date = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `page-notes-${date}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function importFile(file) {
  if (!file) {
    return;
  }
  if (file.size > MAX_STATE_BYTES * 1.25) {
    throw new Error("That file is too large for the Page Notes safety limit.");
  }

  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file is not valid JSON.");
  }

  const response = await requestCommand("import-state", { data });
  selectedId = null;
  detailDirty = false;
  await refreshAll();
  showToast(
    `Imported ${response.importedCount} ${
      response.importedCount === 1 ? "entry" : "entries"
    }. ${response.totalCount} total.`
  );
}

elements.searchInput.addEventListener("input", () => renderIndex());
elements.scopeFilter.addEventListener("change", () => renderIndex());
elements.pinnedFilter.addEventListener("change", () => renderIndex());
elements.unresolvedFilter.addEventListener("change", () => renderIndex());
elements.sortSelect.addEventListener("change", () => renderIndex());

elements.entryIndex.addEventListener("click", (event) => {
  const button = event.target.closest("[data-entry-id]");
  if (!button || button.dataset.entryId === selectedId) {
    return;
  }
  if (
    detailDirty &&
    !window.confirm("Discard the unsaved changes in the reading pane?")
  ) {
    return;
  }

  selectedId = button.dataset.entryId;
  detailDirty = false;
  renderIndex({ preserveDirty: false });
});

[
  elements.detailText,
  elements.detailScope,
  elements.detailCategory,
  elements.detailColor,
  elements.detailTags
].forEach((control) => {
  control.addEventListener("input", markDetailDirty);
  control.addEventListener("change", markDetailDirty);
});

elements.detailPinButton.addEventListener("click", () => {
  const isPinned =
    elements.detailPinButton.getAttribute("aria-pressed") === "true";
  elements.detailPinButton.setAttribute("aria-pressed", String(!isPinned));
  elements.detailPinLabel.textContent = isPinned ? "Pin" : "Pinned";
  markDetailDirty();
});

elements.detailForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void saveDetail().catch((error) => {
    showError(error.message);
    showToast("Entry could not be saved.", true);
    elements.saveDetailButton.disabled = false;
  });
});

elements.detailDeleteButton.addEventListener("click", () => {
  void deleteSelectedEntry().catch((error) => showError(error.message));
});

elements.markerToggle.addEventListener("change", async () => {
  try {
    await requestCommand("update-settings", {
      showMarker: elements.markerToggle.checked
    });
    state.settings.showMarker = elements.markerToggle.checked;
    showToast(
      elements.markerToggle.checked
        ? "Page markers enabled."
        : "Page markers hidden."
    );
  } catch (error) {
    elements.markerToggle.checked = !elements.markerToggle.checked;
    showError(error.message);
  }
});

elements.exportButton.addEventListener("click", () => {
  try {
    createExport();
    showToast("Notebook exported.");
  } catch (error) {
    showError(error.message);
  }
});

elements.importButton.addEventListener("click", () => {
  if (
    detailDirty &&
    !window.confirm("Discard the unsaved changes before importing?")
  ) {
    return;
  }
  elements.importInput.click();
});

elements.importInput.addEventListener("change", () => {
  const [file] = elements.importInput.files;
  void importFile(file)
    .catch((error) => {
      showError(error.message);
      showToast("Import failed.", true);
    })
    .finally(() => {
      elements.importInput.value = "";
    });
});

elements.clearButton.addEventListener("click", () => {
  elements.clearDialog.returnValue = "cancel";
  elements.clearDialog.showModal();
});

elements.clearDialog.addEventListener("close", () => {
  if (elements.clearDialog.returnValue !== "confirm") {
    return;
  }

  void requestCommand("clear-all")
    .then(async () => {
      selectedId = null;
      detailDirty = false;
      await refreshAll();
      showToast("Notebook cleared.");
    })
    .catch((error) => showError(error.message));
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  const typing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;
  if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    elements.searchInput.focus();
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STATE_KEY]?.newValue) {
    return;
  }

  state = sanitizeState(changes[STATE_KEY].newValue);
  renderStats();
  renderIndex({ preserveDirty: true });
  clearTimeout(storageRefreshTimer);
  storageRefreshTimer = setTimeout(() => {
    void refreshStorageUsage().catch((error) => showError(error.message));
  }, 100);
});

async function initialize() {
  populateMetadataControls();
  await refreshAll();
  setInterval(() => {
    void refreshResolutionSnapshot()
      .then(() => {
        renderStats();
        renderIndex({ preserveDirty: true });
      })
      .catch((error) => showError(error.message));
  }, 2_000);
}

initialize().catch((error) => {
  console.error("Page Notes could not initialize its notebook.", error);
  showError("Page Notes could not load the notebook. Refresh to try again.");
});
