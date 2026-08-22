import {
  CATEGORIES,
  COLORS,
  MAX_NOTE_LENGTH,
  STATE_KEY,
  createId,
  getEntriesForPage,
  getPageIdentity,
  isSupportedPageUrl,
  sanitizeState
} from "./lib/core.js";
import {
  extensionApi,
  loadState,
  requestCommand
} from "./lib/storage.js";

const COLOR_VALUES = {
  amber: "#f0b53a",
  cobalt: "#2859bc",
  rose: "#d9657a",
  mint: "#4eaf90"
};

const elements = {
  pageInitial: document.querySelector("#pageInitial"),
  pageHostname: document.querySelector("#pageHostname"),
  pageTitle: document.querySelector("#pageTitle"),
  errorBanner: document.querySelector("#errorBanner"),
  restrictedCard: document.querySelector("#restrictedCard"),
  supportedContent: document.querySelector("#supportedContent"),
  editorEyebrow: document.querySelector("#editorEyebrow"),
  editorTitle: document.querySelector("#editorTitle"),
  newNoteButton: document.querySelector("#newNoteButton"),
  noteText: document.querySelector("#noteText"),
  scopeInputs: [...document.querySelectorAll('input[name="scope"]')],
  saveStatus: document.querySelector("#saveStatus"),
  categorySelect: document.querySelector("#categorySelect"),
  tagsInput: document.querySelector("#tagsInput"),
  colorOptions: document.querySelector("#colorOptions"),
  pinInput: document.querySelector("#pinInput"),
  highlightButton: document.querySelector("#highlightButton"),
  deleteCurrentButton: document.querySelector("#deleteCurrentButton"),
  entryCount: document.querySelector("#entryCount"),
  entryList: document.querySelector("#entryList"),
  emptyState: document.querySelector("#emptyState"),
  openNotebookButton: document.querySelector("#openNotebookButton"),
  toast: document.querySelector("#toast")
};

let state;
let resolutionSnapshot = {};
let currentTab;
let identity;
let draftId = null;
let draftCreatedAt = null;
let hydrating = false;
let editVersion = 0;
let lastSavedVersion = 0;
let saveTimer;
let toastTimer;

function populateControls() {
  const categories = CATEGORIES.map((category) => {
    const option = document.createElement("option");
    option.value = category.id;
    option.textContent = category.label;
    return option;
  });
  elements.categorySelect.replaceChildren(...categories);

  const colors = COLORS.map((color, index) => {
    const label = document.createElement("label");
    label.className = "color-option";
    label.style.setProperty("--swatch", COLOR_VALUES[color.id]);

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "color";
    input.value = color.id;
    input.checked = index === 0;
    input.setAttribute("aria-label", color.label);

    const swatch = document.createElement("span");
    swatch.setAttribute("aria-hidden", "true");
    label.append(input, swatch);
    return label;
  });
  elements.colorOptions.replaceChildren(...colors);
}

function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", isError);
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2_800);
}

function showError(message = "") {
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.toggle("hidden", !message);
}

function setSaveStatus(label, status = "") {
  elements.saveStatus.lastChild.textContent = ` ${label}`;
  elements.saveStatus.classList.toggle("saving", status === "saving");
  elements.saveStatus.classList.toggle("saved", status === "saved");
  elements.saveStatus.classList.toggle("error", status === "error");
}

function setRadioValue(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) {
    input.checked = true;
  }
}

function getRadioValue(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value;
}

function formatRelativeTime(timestamp) {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) {
    return "just now";
  }
  if (elapsed < 60 * 60_000) {
    return `${Math.floor(elapsed / 60_000)}m ago`;
  }
  if (elapsed < 24 * 60 * 60_000) {
    return `${Math.floor(elapsed / (60 * 60_000))}h ago`;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric"
  }).format(new Date(timestamp));
}

function getEntryMeta(entry) {
  const kind = entry.kind === "highlight" ? "Highlight" : "Note";
  const scope = entry.scope === "site" ? "whole site" : "exact page";
  const unresolved =
    entry.kind === "highlight" &&
    (resolutionSnapshot[entry.id] ?? entry.resolution)?.status === "unresolved"
      ? " · needs review"
      : "";
  return `${kind} · ${scope} · ${formatRelativeTime(entry.updatedAt)}${unresolved}`;
}

function createEntryCard(entry) {
  const card = document.createElement("article");
  card.className = "entry-card";
  card.dataset.entryId = entry.id;
  card.style.setProperty("--entry-color", COLOR_VALUES[entry.color]);

  const color = document.createElement("span");
  color.className = "entry-color";
  color.setAttribute("aria-hidden", "true");

  const open = document.createElement("button");
  open.type = "button";
  open.className = "entry-open";
  open.dataset.action = entry.kind === "note" ? "edit" : "notebook";
  const text = document.createElement("strong");
  text.textContent = entry.text.replace(/\s+/g, " ");
  const meta = document.createElement("span");
  meta.textContent = getEntryMeta(entry);
  open.append(text, meta);

  const actions = document.createElement("div");
  actions.className = "entry-actions";

  const pin = document.createElement("button");
  pin.type = "button";
  pin.dataset.action = "pin";
  pin.classList.toggle("pinned", entry.pinned);
  pin.textContent = "⌖";
  pin.setAttribute(
    "aria-label",
    `${entry.pinned ? "Unpin" : "Pin"} ${entry.kind}`
  );
  pin.title = entry.pinned ? "Unpin" : "Pin";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.dataset.action = "delete";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Delete ${entry.kind}`);
  remove.title = "Delete";

  actions.append(pin, remove);
  card.append(color, open, actions);
  return card;
}

function getCurrentEntries() {
  return getEntriesForPage(state.entries, identity).sort(
    (left, right) =>
      Number(right.pinned) - Number(left.pinned) ||
      right.updatedAt - left.updatedAt
  );
}

function renderEntries() {
  const entries = getCurrentEntries();
  elements.entryCount.textContent = `${entries.length} ${
    entries.length === 1 ? "entry" : "entries"
  }`;
  elements.entryList.replaceChildren(...entries.map(createEntryCard));
  elements.entryList.classList.toggle("hidden", entries.length === 0);
  elements.emptyState.classList.toggle("hidden", entries.length !== 0);
}

function resetEditor({ focus = false } = {}) {
  clearTimeout(saveTimer);
  hydrating = true;
  draftId = null;
  draftCreatedAt = null;
  elements.noteText.value = "";
  setRadioValue("scope", "page");
  elements.categorySelect.value = "general";
  elements.tagsInput.value = "";
  setRadioValue("color", "amber");
  elements.pinInput.checked = false;
  elements.editorEyebrow.textContent = "New note";
  elements.editorTitle.textContent = "Write it where it matters.";
  elements.deleteCurrentButton.classList.add("hidden");
  setSaveStatus("Start typing");
  showError();
  hydrating = false;
  if (focus) {
    elements.noteText.focus();
  }
}

function loadNote(entry) {
  clearTimeout(saveTimer);
  hydrating = true;
  draftId = entry.id;
  draftCreatedAt = entry.createdAt;
  elements.noteText.value = entry.text;
  setRadioValue("scope", entry.scope);
  elements.categorySelect.value = entry.category;
  elements.tagsInput.value = entry.tags.join(", ");
  setRadioValue("color", entry.color);
  elements.pinInput.checked = entry.pinned;
  elements.editorEyebrow.textContent = "Editing note";
  elements.editorTitle.textContent =
    entry.scope === "site" ? `Across ${entry.hostname}` : "Attached to this page";
  elements.deleteCurrentButton.classList.remove("hidden");
  setSaveStatus("Saved", "saved");
  showError();
  hydrating = false;
  elements.noteText.focus();
}

function readDraft() {
  const existing = state.entries.find((entry) => entry.id === draftId);
  const scope = getRadioValue("scope") ?? "page";
  const useCurrentSource =
    !existing || (existing.scope === "site" && scope === "page");

  return {
    id: draftId ?? createId("note"),
    kind: "note",
    scope,
    url: useCurrentSource ? identity.url : existing.url,
    title: useCurrentSource
      ? currentTab.title || identity.title
      : existing.title,
    text: elements.noteText.value,
    tags: elements.tagsInput.value,
    category: elements.categorySelect.value,
    color: getRadioValue("color") ?? "amber",
    pinned: elements.pinInput.checked,
    createdAt: draftCreatedAt ?? Date.now()
  };
}

async function saveDraft(version) {
  const text = elements.noteText.value.trim();
  if (!text) {
    setSaveStatus(draftId ? "Empty note not saved" : "Start typing");
    return;
  }

  setSaveStatus("Saving…", "saving");
  try {
    const draft = readDraft();
    draftId = draft.id;
    draftCreatedAt = draft.createdAt;
    const response = await requestCommand("upsert-entry", { entry: draft });
    state = await loadState();
    renderEntries();

    if (version === editVersion) {
      lastSavedVersion = version;
      elements.editorEyebrow.textContent = "Editing note";
      elements.editorTitle.textContent =
        response.entry.scope === "site"
          ? `Across ${response.entry.hostname}`
          : "Attached to this page";
      elements.deleteCurrentButton.classList.remove("hidden");
      setSaveStatus("Saved", "saved");
      showError();
    }
  } catch (error) {
    setSaveStatus("Save failed", "error");
    showError(error.message);
  }
}

function queueAutosave() {
  if (hydrating) {
    return;
  }

  clearTimeout(saveTimer);
  editVersion += 1;
  const version = editVersion;
  const text = elements.noteText.value.trim();
  if (!text) {
    setSaveStatus(draftId ? "Empty note not saved" : "Start typing");
    return;
  }

  if (elements.noteText.value.length >= MAX_NOTE_LENGTH) {
    setSaveStatus("Character limit reached");
  } else {
    setSaveStatus("Unsaved");
  }
  saveTimer = setTimeout(() => void saveDraft(version), 500);
}

async function flushDraft() {
  clearTimeout(saveTimer);
  if (!elements.noteText.value.trim() || lastSavedVersion === editVersion) {
    return;
  }
  await saveDraft(editVersion);
}

async function deleteEntryById(entryId) {
  const entry = state.entries.find((candidate) => candidate.id === entryId);
  if (!entry) {
    throw new Error("That entry no longer exists.");
  }
  if (!window.confirm(`Delete this ${entry.kind}? This cannot be undone.`)) {
    return;
  }

  if (draftId === entryId) {
    clearTimeout(saveTimer);
    editVersion += 1;
    lastSavedVersion = editVersion;
  }
  await requestCommand("delete-entry", { entryId });
  state = await loadState();
  if (draftId === entryId) {
    resetEditor();
  }
  renderEntries();
  showToast(`${entry.kind === "note" ? "Note" : "Highlight"} deleted.`);
}

async function togglePin(entry) {
  if (draftId === entry.id) {
    await flushDraft();
    entry =
      state.entries.find((candidate) => candidate.id === entry.id) ?? entry;
  }
  await requestCommand("upsert-entry", {
    entry: {
      ...entry,
      pinned: !entry.pinned
    }
  });
  state = await loadState();
  if (draftId === entry.id) {
    elements.pinInput.checked = !entry.pinned;
  }
  renderEntries();
}

elements.noteText.addEventListener("input", queueAutosave);
elements.tagsInput.addEventListener("input", queueAutosave);
elements.categorySelect.addEventListener("change", queueAutosave);
elements.pinInput.addEventListener("change", queueAutosave);
elements.scopeInputs.forEach((input) =>
  input.addEventListener("change", queueAutosave)
);
elements.colorOptions.addEventListener("change", queueAutosave);

elements.newNoteButton.addEventListener("click", () => {
  void flushDraft()
    .then(() => resetEditor({ focus: true }))
    .catch((error) => showError(error.message));
});

elements.deleteCurrentButton.addEventListener("click", () => {
  if (!draftId) {
    return;
  }
  void deleteEntryById(draftId).catch((error) => {
    showError(error.message);
  });
});

elements.entryList.addEventListener("click", (event) => {
  const actionButton = event.target.closest("[data-action]");
  const card = event.target.closest("[data-entry-id]");
  if (!actionButton || !card) {
    return;
  }

  const entry = state.entries.find(
    (candidate) => candidate.id === card.dataset.entryId
  );
  if (!entry) {
    showError("That entry no longer exists.");
    return;
  }

  const action = actionButton.dataset.action;
  if (action === "edit" && entry.kind === "note") {
    void flushDraft()
      .then(() => loadNote(entry))
      .catch((error) => showError(error.message));
    return;
  }
  if (action === "notebook") {
    void requestCommand("open-notebook").catch((error) => showError(error.message));
    return;
  }
  if (action === "pin") {
    void togglePin(entry).catch((error) => showError(error.message));
    return;
  }
  if (action === "delete") {
    void deleteEntryById(entry.id).catch((error) => showError(error.message));
  }
});

elements.highlightButton.addEventListener("click", async () => {
  if (!currentTab?.id) {
    showError("Page Notes could not identify the active tab.");
    return;
  }

  elements.highlightButton.disabled = true;
  showError();
  try {
    await requestCommand("capture-selection-in-tab", {
      tabId: currentTab.id,
      frameId: 0,
      expectedText: ""
    });
    state = await loadState();
    renderEntries();
    showToast("Highlight saved.");
  } catch (error) {
    const message = /Receiving end does not exist/i.test(error.message)
      ? "Reload this page once so Page Notes can attach highlights."
      : error.message;
    showError(message);
  } finally {
    elements.highlightButton.disabled = false;
  }
});

elements.openNotebookButton.addEventListener("click", () => {
  void flushDraft()
    .then(() => requestCommand("open-notebook"))
    .catch((error) => showError(error.message));
});

window.addEventListener("pagehide", () => {
  if (elements.noteText.value.trim() && lastSavedVersion !== editVersion) {
    clearTimeout(saveTimer);
    void saveDraft(editVersion);
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (
    areaName !== "local" ||
    !changes[STATE_KEY]?.newValue ||
    !identity
  ) {
    return;
  }

  state = sanitizeState(changes[STATE_KEY].newValue);
  if (draftId && !state.entries.some((entry) => entry.id === draftId)) {
    resetEditor();
  }
  renderEntries();
});

async function initialize() {
  populateControls();
  const [loadedState, tabs, resolutionResponse] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ active: true, currentWindow: true }),
    requestCommand("get-resolution-snapshot")
  ]);
  state = loadedState;
  [currentTab] = tabs;
  resolutionSnapshot = resolutionResponse.resolutions ?? {};

  const supported = isSupportedPageUrl(currentTab?.url);
  elements.supportedContent.classList.toggle("hidden", !supported);
  elements.restrictedCard.classList.toggle("hidden", supported);

  if (!supported) {
    elements.pageHostname.textContent = "Restricted browser page";
    elements.pageTitle.textContent = currentTab?.title || "Page unavailable";
    elements.pageInitial.textContent = "×";
    return;
  }

  identity = getPageIdentity(currentTab.url, currentTab.title);
  elements.pageHostname.textContent = identity.hostname;
  elements.pageTitle.textContent = identity.title;
  elements.pageInitial.textContent = identity.hostname.at(0) || "P";
  resetEditor();
  renderEntries();
  elements.noteText.focus();
}

initialize().catch((error) => {
  console.error("Page Notes could not initialize its popup.", error);
  showError("Page Notes could not load. Close and reopen the popup to try again.");
});
