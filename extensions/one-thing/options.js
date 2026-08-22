import {
  MAX_LINKS,
  STATE_KEY,
  localDayKey,
  normalizeQuickLinkUrl,
  sanitizeState
} from "./lib/core.js";
import {
  dispatchStateAction,
  extensionApi
} from "./lib/storage.js";

const SECTION_COPY = {
  appearance: ["Make it yours", "Appearance"],
  focus: ["Protect your attention", "Focus & rollover"],
  links: ["Keep only what helps", "Quick links"],
  history: ["Look back lightly", "History"],
  data: ["Private by default", "Data & privacy"]
};

const OUTCOME_COPY = {
  completed: { mark: "✓", label: "Completed" },
  replaced: { mark: "→", label: "Replaced" },
  expired: { mark: "·", label: "Let go" }
};

const elements = {
  sectionEyebrow: document.querySelector("#sectionEyebrow"),
  sectionTitle: document.querySelector("#sectionTitle"),
  sectionNav: document.querySelector(".section-nav"),
  panels: [...document.querySelectorAll("[data-panel]")],
  navItems: [...document.querySelectorAll("[data-section]")],
  saveStatus: document.querySelector("#saveStatus"),
  themeChoices: [...document.querySelectorAll("[data-theme-value]")],
  accentChoices: [...document.querySelectorAll("[data-accent-value]")],
  rolloverChoices: [...document.querySelectorAll("[data-rollover-value]")],
  showDateToggle: document.querySelector("#showDateToggle"),
  showClockToggle: document.querySelector("#showClockToggle"),
  motionSelect: document.querySelector("#motionSelect"),
  showTimerToggle: document.querySelector("#showTimerToggle"),
  focusMinutesInput: document.querySelector("#focusMinutesInput"),
  breakMinutesInput: document.querySelector("#breakMinutesInput"),
  soundToggle: document.querySelector("#soundToggle"),
  linkCapacity: document.querySelector("#linkCapacity"),
  linkForm: document.querySelector("#linkForm"),
  linkLabelInput: document.querySelector("#linkLabelInput"),
  linkUrlInput: document.querySelector("#linkUrlInput"),
  saveLinkButton: document.querySelector("#saveLinkButton"),
  cancelLinkEditButton: document.querySelector("#cancelLinkEditButton"),
  linkList: document.querySelector("#linkList"),
  linkEmpty: document.querySelector("#linkEmpty"),
  historyNavCount: document.querySelector("#historyNavCount"),
  historyTotal: document.querySelector("#historyTotal"),
  completedTotal: document.querySelector("#completedTotal"),
  replacedTotal: document.querySelector("#replacedTotal"),
  historySearch: document.querySelector("#historySearch"),
  historyList: document.querySelector("#historyList"),
  historyEmpty: document.querySelector("#historyEmpty"),
  historyEmptyTitle: document.querySelector("#historyEmptyTitle"),
  historyEmptyCopy: document.querySelector("#historyEmptyCopy"),
  clearHistoryButton: document.querySelector("#clearHistoryButton"),
  clearHistoryDialog: document.querySelector("#clearHistoryDialog"),
  cancelClearHistoryButton: document.querySelector("#cancelClearHistoryButton"),
  confirmClearHistoryButton: document.querySelector("#confirmClearHistoryButton"),
  exportButton: document.querySelector("#exportButton"),
  importButton: document.querySelector("#importButton"),
  importFileInput: document.querySelector("#importFileInput"),
  importDialog: document.querySelector("#importDialog"),
  importSummary: document.querySelector("#importSummary"),
  cancelImportButton: document.querySelector("#cancelImportButton"),
  confirmImportButton: document.querySelector("#confirmImportButton"),
  toast: document.querySelector("#toast")
};

let state;
let activeSection = "appearance";
let editingLinkId = null;
let pendingImport = null;
let toastTimeout;
let statusTimeout;

function showToast(message, error = false) {
  clearTimeout(toastTimeout);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("visible");
  toastTimeout = setTimeout(() => {
    elements.toast.classList.remove("visible");
  }, 3200);
}

function setSaveStatus(status, text) {
  clearTimeout(statusTimeout);
  elements.saveStatus.classList.remove("saving", "error");
  if (status !== "saved") {
    elements.saveStatus.classList.add(status);
  }
  elements.saveStatus.lastChild.textContent = text;
  if (status === "saved") {
    statusTimeout = setTimeout(() => {
      elements.saveStatus.lastChild.textContent = "Saved locally";
    }, 1800);
  }
}

function applyAppearance() {
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.accent = state.settings.accent;
  document.documentElement.dataset.motion = state.settings.motion;
}

function setRadioChoices(choices, selectedValue, dataKey) {
  for (const choice of choices) {
    const checked = choice.dataset[dataKey] === selectedValue;
    choice.setAttribute("aria-checked", String(checked));
    choice.tabIndex = checked ? 0 : -1;
  }
}

function enableRadioKeyboard(choices) {
  for (const choice of choices) {
    choice.addEventListener("keydown", (event) => {
      const currentIndex = choices.indexOf(choice);
      let nextIndex;
      if (["ArrowRight", "ArrowDown"].includes(event.key)) {
        nextIndex = (currentIndex + 1) % choices.length;
      } else if (["ArrowLeft", "ArrowUp"].includes(event.key)) {
        nextIndex = (currentIndex - 1 + choices.length) % choices.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = choices.length - 1;
      } else {
        return;
      }

      event.preventDefault();
      choices[nextIndex].focus();
      choices[nextIndex].click();
    });
  }
}

function setToggle(element, checked) {
  element.setAttribute("aria-checked", String(checked));
}

function renderSettings() {
  applyAppearance();
  setRadioChoices(elements.themeChoices, state.settings.theme, "themeValue");
  setRadioChoices(elements.accentChoices, state.settings.accent, "accentValue");
  setRadioChoices(
    elements.rolloverChoices,
    state.settings.rolloverPolicy,
    "rolloverValue"
  );
  setToggle(elements.showDateToggle, state.settings.showDate);
  setToggle(elements.showClockToggle, state.settings.showClock);
  setToggle(elements.showTimerToggle, state.settings.showTimer);
  setToggle(elements.soundToggle, state.settings.timer.sound);
  elements.motionSelect.value = state.settings.motion;
  elements.focusMinutesInput.value = String(state.settings.timer.focusMinutes);
  elements.breakMinutesInput.value = String(state.settings.timer.breakMinutes);
}

function createQuietButton(label, action, id) {
  const button = document.createElement("button");
  button.className = "button button-quiet";
  button.type = "button";
  button.textContent = label;
  button.dataset.action = action;
  button.dataset.linkId = id;
  return button;
}

function createLinkRow(link) {
  const row = document.createElement("article");
  row.className = "link-row";
  row.dataset.linkId = link.id;

  const initial = document.createElement("span");
  initial.className = "link-initial";
  initial.textContent = link.label.slice(0, 1).toUpperCase();

  const identity = document.createElement("div");
  identity.className = "link-identity";
  const label = document.createElement("strong");
  label.textContent = link.label;
  const url = document.createElement("span");
  url.textContent = link.url;
  identity.append(label, url);

  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(
    createQuietButton("Edit", "edit-link", link.id),
    createQuietButton("Remove", "remove-link", link.id)
  );

  row.append(initial, identity, actions);
  return row;
}

function renderLinks() {
  const links = state.settings.quickLinks;
  elements.linkCapacity.textContent = `${links.length} / ${MAX_LINKS}`;
  elements.linkList.replaceChildren(...links.map(createLinkRow));
  elements.linkEmpty.hidden = links.length > 0;
  elements.saveLinkButton.disabled = links.length >= MAX_LINKS && !editingLinkId;
}

function formatHistoryDate(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

function createHistoryEntry(entry) {
  const copy = OUTCOME_COPY[entry.outcome];
  const item = document.createElement("article");
  item.className = "history-entry";
  item.dataset.outcome = entry.outcome;

  const mark = document.createElement("span");
  mark.className = "outcome-mark";
  mark.textContent = copy.mark;

  const text = document.createElement("div");
  text.className = "history-copy";
  const title = document.createElement("strong");
  title.textContent = entry.title;
  text.append(title);
  if (entry.why) {
    const why = document.createElement("p");
    why.textContent = entry.why;
    text.append(why);
  }

  const meta = document.createElement("div");
  meta.className = "history-meta";
  const outcome = document.createElement("span");
  outcome.textContent = copy.label;
  const time = document.createElement("time");
  time.dateTime = new Date(entry.endedAt).toISOString();
  time.textContent = formatHistoryDate(entry.endedAt);
  meta.append(outcome, time);

  item.append(mark, text, meta);
  return item;
}

function renderHistory() {
  const history = state.history;
  const completed = history.filter((entry) => entry.outcome === "completed").length;
  const changed = history.filter((entry) => entry.outcome !== "completed").length;
  elements.historyNavCount.textContent = String(history.length);
  elements.historyTotal.textContent = String(history.length);
  elements.completedTotal.textContent = String(completed);
  elements.replacedTotal.textContent = String(changed);
  elements.clearHistoryButton.disabled = history.length === 0;

  const query = elements.historySearch.value.trim().toLocaleLowerCase();
  const filtered = query
    ? history.filter((entry) =>
        [entry.title, entry.why, OUTCOME_COPY[entry.outcome].label]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query)
      )
    : history;
  elements.historyList.replaceChildren(...filtered.map(createHistoryEntry));
  elements.historyEmpty.hidden = filtered.length > 0;
  elements.historyEmptyTitle.textContent =
    query && history.length ? "Nothing matches" : "History is quiet";
  elements.historyEmptyCopy.textContent =
    query && history.length
      ? "Try a different title, reason, or outcome."
      : "Completed and replaced priorities will appear here.";
}

function render() {
  renderSettings();
  renderLinks();
  renderHistory();
}

function showSection(section) {
  if (!SECTION_COPY[section]) {
    return;
  }
  activeSection = section;
  const [eyebrow, title] = SECTION_COPY[section];
  elements.sectionEyebrow.textContent = eyebrow;
  elements.sectionTitle.textContent = title;

  for (const item of elements.navItems) {
    item.classList.toggle("active", item.dataset.section === section);
    if (item.dataset.section === section) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }
  }
  for (const panel of elements.panels) {
    const active = panel.dataset.panel === section;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  }
  history.replaceState(null, "", `#${section}`);
}

async function persist(action, message) {
  setSaveStatus("saving", "Saving…");
  try {
    state = await dispatchStateAction(action);
    render();
    setSaveStatus("saved", "Saved");
    if (message) {
      showToast(message);
    }
    return true;
  } catch (error) {
    setSaveStatus("error", "Save failed");
    render();
    showToast(error.message, true);
    return false;
  }
}

function saveSettings(patch) {
  return persist({ type: "settings-update", patch });
}

function toggleSetting(key, element) {
  const nextValue = !state.settings[key];
  setToggle(element, nextValue);
  void saveSettings({ [key]: nextValue });
}

function resetLinkForm() {
  editingLinkId = null;
  elements.linkForm.reset();
  elements.saveLinkButton.textContent = "Add link";
  elements.cancelLinkEditButton.hidden = true;
  renderLinks();
}

function beginLinkEdit(link) {
  editingLinkId = link.id;
  elements.linkLabelInput.value = link.label;
  elements.linkUrlInput.value = link.url;
  elements.saveLinkButton.textContent = "Save link";
  elements.cancelLinkEditButton.hidden = false;
  elements.linkLabelInput.focus();
  renderLinks();
}

async function handleLinkSubmit(event) {
  event.preventDefault();
  try {
    const url = normalizeQuickLinkUrl(elements.linkUrlInput.value);
    const label = elements.linkLabelInput.value;
    const existing = state.settings.quickLinks.find(
      (link) => link.id === editingLinkId
    );
    const duplicate = state.settings.quickLinks.find(
      (link) => link.url === url && link.id !== existing?.id
    );
    if (duplicate) {
      throw new Error("That URL is already in your quick links.");
    }
    if (!existing && state.settings.quickLinks.length >= MAX_LINKS) {
      throw new Error(`One Thing keeps at most ${MAX_LINKS} quick links.`);
    }

    const saved = await persist({
      type: existing ? "link-edit" : "link-add",
      id: existing?.id,
      link: { label, url }
    });
    if (!saved) {
      return;
    }
    resetLinkForm();
    showToast(existing ? "Quick link updated." : "Quick link added.");
  } catch (error) {
    elements.linkUrlInput.setCustomValidity(error.message);
    elements.linkUrlInput.reportValidity();
    elements.linkUrlInput.setCustomValidity("");
  }
}

function exportState() {
  const payload = {
    format: "one-thing-backup",
    backupVersion: 1,
    exportedAt: new Date().toISOString(),
    state
  };
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `one-thing-${localDayKey()}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  showToast("Backup exported.");
}

async function prepareImport(file) {
  if (!file) {
    return;
  }
  try {
    if (file.size > 5 * 1024 * 1024) {
      throw new Error("That backup is too large to import.");
    }
    const parsed = JSON.parse(await file.text());
    const rawState =
      parsed?.format === "one-thing-backup" && parsed.state ? parsed.state : parsed;
    if (
      !rawState ||
      typeof rawState !== "object" ||
      !["version", "current", "priority", "settings", "preferences", "history"].some(
        (key) => Object.hasOwn(rawState, key)
      )
    ) {
      throw new Error("That JSON file is not a One Thing backup.");
    }
    pendingImport = sanitizeState(rawState);
    const priorityCopy = pendingImport.current
      ? `one current priority and ${pendingImport.history.length} history entries`
      : `${pendingImport.history.length} history entries`;
    elements.importSummary.textContent = `This will replace local data with ${priorityCopy}, plus its settings and quick links.`;
    elements.importDialog.showModal();
  } catch (error) {
    pendingImport = null;
    showToast(
      error instanceof SyntaxError ? "That file is not valid JSON." : error.message,
      true
    );
  } finally {
    elements.importFileInput.value = "";
  }
}

elements.sectionNav.addEventListener("click", (event) => {
  const item = event.target.closest("[data-section]");
  if (item) {
    showSection(item.dataset.section);
  }
});

for (const choice of elements.themeChoices) {
  choice.addEventListener("click", () => {
    void saveSettings({ theme: choice.dataset.themeValue });
  });
}

for (const choice of elements.accentChoices) {
  choice.addEventListener("click", () => {
    void saveSettings({ accent: choice.dataset.accentValue });
  });
}

for (const choice of elements.rolloverChoices) {
  choice.addEventListener("click", () => {
    void saveSettings({ rolloverPolicy: choice.dataset.rolloverValue });
  });
}

enableRadioKeyboard(elements.themeChoices);
enableRadioKeyboard(elements.accentChoices);
enableRadioKeyboard(elements.rolloverChoices);

elements.showDateToggle.addEventListener("click", () => {
  toggleSetting("showDate", elements.showDateToggle);
});
elements.showClockToggle.addEventListener("click", () => {
  toggleSetting("showClock", elements.showClockToggle);
});
elements.showTimerToggle.addEventListener("click", () => {
  toggleSetting("showTimer", elements.showTimerToggle);
});
elements.soundToggle.addEventListener("click", () => {
  void saveSettings({
    timer: { sound: !state.settings.timer.sound }
  });
});
elements.motionSelect.addEventListener("change", () => {
  void saveSettings({ motion: elements.motionSelect.value });
});

for (const [input, key] of [
  [elements.focusMinutesInput, "focusMinutes"],
  [elements.breakMinutesInput, "breakMinutes"]
]) {
  input.addEventListener("change", () => {
    if (!input.reportValidity()) {
      input.value = String(state.settings.timer[key]);
      return;
    }
    void saveSettings({ timer: { [key]: Number(input.value) } });
  });
}

elements.linkForm.addEventListener("submit", (event) => {
  void handleLinkSubmit(event);
});
elements.cancelLinkEditButton.addEventListener("click", resetLinkForm);
elements.linkList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action][data-link-id]");
  if (!button) {
    return;
  }
  const link = state.settings.quickLinks.find(
    (candidate) => candidate.id === button.dataset.linkId
  );
  if (!link) {
    showToast("That quick link no longer exists.", true);
    return;
  }

  if (button.dataset.action === "edit-link") {
    beginLinkEdit(link);
    return;
  }
  if (button.dataset.action === "remove-link") {
    void persist({
      type: "link-remove",
      id: link.id
    }).then((saved) => {
      if (!saved) {
        return;
      }
      if (editingLinkId === link.id) {
        resetLinkForm();
      }
      showToast("Quick link removed.");
    });
  }
});

elements.historySearch.addEventListener("input", renderHistory);
elements.clearHistoryButton.addEventListener("click", () => {
  elements.clearHistoryDialog.showModal();
});
elements.cancelClearHistoryButton.addEventListener("click", () => {
  elements.clearHistoryDialog.close();
});
elements.confirmClearHistoryButton.addEventListener("click", async () => {
  elements.confirmClearHistoryButton.disabled = true;
  const cleared = await persist({ type: "history-clear" }, "History cleared.");
  elements.confirmClearHistoryButton.disabled = false;
  if (cleared) {
    elements.clearHistoryDialog.close();
  }
});

elements.exportButton.addEventListener("click", exportState);
elements.importButton.addEventListener("click", () => {
  elements.importFileInput.click();
});
elements.importFileInput.addEventListener("change", () => {
  void prepareImport(elements.importFileInput.files?.[0]);
});
elements.cancelImportButton.addEventListener("click", () => {
  pendingImport = null;
  elements.importDialog.close();
});
elements.confirmImportButton.addEventListener("click", async () => {
  if (!pendingImport) {
    showToast("Choose a valid backup first.", true);
    return;
  }
  elements.confirmImportButton.disabled = true;
  try {
    state = await dispatchStateAction({
      type: "state-replace",
      value: pendingImport
    });
    pendingImport = null;
    resetLinkForm();
    render();
    elements.importDialog.close();
    showToast("Backup imported.");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.confirmImportButton.disabled = false;
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  state = await dispatchStateAction({ type: "reconcile" });
  render();
  const requestedSection = location.hash.slice(1);
  showSection(SECTION_COPY[requestedSection] ? requestedSection : activeSection);
}

initialize().catch((error) => {
  console.error("One Thing could not initialize settings.", error);
  setSaveStatus("error", "Could not load");
  showToast(error.message, true);
});
