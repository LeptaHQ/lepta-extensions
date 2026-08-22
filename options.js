import {
  MAX_MESSAGE_LENGTH,
  MESSAGE_PRESETS,
  STATE_KEY,
  createSite,
  getPauseDescription,
  getSiteDurationLabel,
  getSiteMessage,
  isPaused,
  isSiteBlocking,
  isSiteExpired,
  normalizeDomain,
  normalizeBlockDurationDays,
  renewSiteBlock,
  setSiteBlockDuration,
  sanitizeState
} from "./lib/core.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  protectionState: document.querySelector("#protectionState"),
  protectionLabel: document.querySelector("#protectionLabel"),
  activeCount: document.querySelector("#activeCount"),
  totalCount: document.querySelector("#totalCount"),
  formEyebrow: document.querySelector("#formEyebrow"),
  formTitle: document.querySelector("#formTitle"),
  cancelEditButton: document.querySelector("#cancelEditButton"),
  siteForm: document.querySelector("#siteForm"),
  siteInput: document.querySelector("#siteInput"),
  durationDaysInput: document.querySelector("#durationDaysInput"),
  blockForeverInput: document.querySelector("#blockForeverInput"),
  messageSelect: document.querySelector("#messageSelect"),
  customMessageField: document.querySelector("#customMessageField"),
  customMessageInput: document.querySelector("#customMessageInput"),
  characterCount: document.querySelector("#characterCount"),
  messagePreview: document.querySelector("#messagePreview"),
  submitButton: document.querySelector("#submitButton"),
  pauseStatus: document.querySelector("#pauseStatus"),
  pauseStatusTitle: document.querySelector("#pauseStatusTitle"),
  pauseStatusCopy: document.querySelector("#pauseStatusCopy"),
  pauseActions: document.querySelector("#pauseActions"),
  pauseUntilTomorrow: document.querySelector("#pauseUntilTomorrow"),
  resumeButton: document.querySelector("#resumeButton"),
  searchInput: document.querySelector("#searchInput"),
  siteList: document.querySelector("#siteList"),
  emptyState: document.querySelector("#emptyState"),
  emptyTitle: document.querySelector("#emptyTitle"),
  emptyCopy: document.querySelector("#emptyCopy"),
  toast: document.querySelector("#toast")
};

let state;
let editingSiteId = null;
let toastTimer;

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2600);
}

function populateMessageOptions() {
  const options = MESSAGE_PRESETS.map((preset) => {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.label;
    return option;
  });
  elements.messageSelect.replaceChildren(...options);
}

function updateMessagePreview() {
  const isCustom = elements.messageSelect.value === "custom";
  elements.customMessageField.classList.toggle("hidden", !isCustom);
  elements.characterCount.textContent = String(elements.customMessageInput.value.length);

  const selectedPreset = MESSAGE_PRESETS.find(
    (preset) => preset.id === elements.messageSelect.value
  );
  elements.messagePreview.textContent = isCustom
    ? elements.customMessageInput.value.trim() || "Your message will appear here."
    : selectedPreset?.message ?? "";
}

function updateDurationControl() {
  elements.durationDaysInput.disabled = elements.blockForeverInput.checked;
}

function getSelectedDurationDays() {
  return elements.blockForeverInput.checked
    ? null
    : normalizeBlockDurationDays(elements.durationDaysInput.value);
}

function describeDuration(durationDays) {
  if (durationDays === null) {
    return "with no end date";
  }
  return `for ${durationDays} ${durationDays === 1 ? "day" : "days"}`;
}

function resetForm() {
  editingSiteId = null;
  elements.siteForm.reset();
  elements.messageSelect.value = "attention";
  elements.durationDaysInput.value = "7";
  elements.blockForeverInput.checked = false;
  elements.formEyebrow.textContent = "New boundary";
  elements.formTitle.textContent = "Block a website";
  elements.submitButton.textContent = "Add to my quiet list";
  elements.cancelEditButton.classList.add("hidden");
  updateDurationControl();
  updateMessagePreview();
}

function renderPauseState() {
  const paused = isPaused(state);
  elements.protectionState.classList.toggle("paused", paused);
  elements.protectionLabel.textContent = paused
    ? getPauseDescription(state.pausedUntil)
    : "Protection active";
  elements.pauseStatus.classList.toggle("paused", paused);
  elements.pauseStatusTitle.textContent = paused
    ? "Touch Grass is paused"
    : "Touch Grass is active";
  elements.pauseStatusCopy.textContent = paused
    ? getPauseDescription(state.pausedUntil)
    : "Your enabled sites are blocked.";
  elements.pauseActions.classList.toggle("hidden", paused);
  elements.resumeButton.classList.toggle("hidden", !paused);
}

function createSiteCard(site) {
  const blocking = isSiteBlocking(site);
  const card = document.createElement("article");
  card.className = `site-card${blocking ? "" : " disabled"}${
    isSiteExpired(site) ? " expired" : ""
  }`;
  card.dataset.siteId = site.id;

  const identity = document.createElement("div");
  identity.className = "site-identity";

  const icon = document.createElement("span");
  icon.className = "site-icon";
  icon.textContent = site.domain.at(0) ?? "?";

  const details = document.createElement("div");
  details.className = "site-details";

  const heading = document.createElement("h3");
  heading.textContent = site.domain;

  const message = document.createElement("p");
  message.textContent = `“${getSiteMessage(site)}”`;

  const timing = document.createElement("span");
  timing.className = "site-timing";
  timing.textContent = getSiteDurationLabel(site);

  details.append(heading, message, timing);
  identity.append(icon, details);

  const actions = document.createElement("div");
  actions.className = "site-actions";

  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "icon-button";
  edit.dataset.action = "edit";
  edit.textContent = "Edit";
  edit.setAttribute("aria-label", `Edit ${site.domain}`);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "icon-button remove";
  remove.dataset.action = "remove";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove ${site.domain}`);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "toggle";
  toggle.dataset.action = "toggle";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(blocking));
  toggle.setAttribute(
    "aria-label",
    `${blocking ? "Allow" : "Block"} ${site.domain}`
  );

  actions.append(edit, remove, toggle);
  card.append(identity, actions);
  return card;
}

function renderSiteList() {
  const query = elements.searchInput.value.trim().toLowerCase();
  const matchingSites = [...state.sites]
    .filter(
      (site) =>
        !query ||
        site.domain.includes(query) ||
        getSiteMessage(site).toLowerCase().includes(query) ||
        getSiteDurationLabel(site).toLowerCase().includes(query)
    )
    .sort((left, right) => right.createdAt - left.createdAt);

  elements.siteList.replaceChildren(...matchingSites.map(createSiteCard));
  elements.siteList.classList.toggle("hidden", matchingSites.length === 0);
  elements.emptyState.classList.toggle("hidden", matchingSites.length !== 0);

  if (state.sites.length && !matchingSites.length) {
    elements.emptyTitle.textContent = "No quiet sites match that search.";
    elements.emptyCopy.textContent = "Try a different domain or message.";
  } else {
    elements.emptyTitle.textContent = "Your quiet list is wide open.";
    elements.emptyCopy.textContent =
      "Add a website above and Touch Grass will take it from there.";
  }
}

function render() {
  const activeCount = state.sites.filter((site) => isSiteBlocking(site)).length;
  elements.activeCount.textContent = String(activeCount);
  elements.totalCount.textContent = String(state.sites.length);
  renderPauseState();
  renderSiteList();
}

async function persist(nextState, successMessage) {
  state = await saveState(nextState);
  render();
  if (successMessage) {
    showToast(successMessage);
  }
}

function startEditing(site) {
  editingSiteId = site.id;
  elements.siteInput.value = site.domain;
  elements.blockForeverInput.checked = site.blockDurationDays === null;
  elements.durationDaysInput.value = String(site.blockDurationDays ?? 7);
  elements.messageSelect.value = site.messageId;
  elements.customMessageInput.value = site.customMessage;
  elements.formEyebrow.textContent = "Editing boundary";
  elements.formTitle.textContent = site.domain;
  elements.submitButton.textContent = "Save changes";
  elements.cancelEditButton.classList.remove("hidden");
  updateDurationControl();
  updateMessagePreview();
  document.querySelector(".add-panel").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
  elements.siteInput.focus({ preventScroll: true });
}

elements.messageSelect.addEventListener("change", updateMessagePreview);
elements.customMessageInput.addEventListener("input", updateMessagePreview);
elements.blockForeverInput.addEventListener("change", updateDurationControl);
elements.searchInput.addEventListener("input", renderSiteList);
elements.cancelEditButton.addEventListener("click", resetForm);

elements.siteForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  try {
    const domain = normalizeDomain(elements.siteInput.value);
    const messageId = elements.messageSelect.value;
    const customMessage = elements.customMessageInput.value.trim();
    const blockDurationDays = getSelectedDurationDays();

    if (messageId === "custom" && !customMessage) {
      throw new Error("Write a custom message first.");
    }

    const duplicate = state.sites.find(
      (site) => site.domain === domain && site.id !== editingSiteId
    );
    if (duplicate) {
      throw new Error(`${domain} is already on your quiet list.`);
    }

    if (editingSiteId) {
      const site = state.sites.find((candidate) => candidate.id === editingSiteId);
      if (!site) {
        throw new Error("That site no longer exists.");
      }
      site.domain = domain;
      site.messageId = messageId;
      site.customMessage = customMessage.slice(0, MAX_MESSAGE_LENGTH);
      if (
        site.blockDurationDays !== blockDurationDays ||
        isSiteExpired(site)
      ) {
        setSiteBlockDuration(site, blockDurationDays);
      }
      await persist(state, `${domain} updated.`);
    } else {
      state.sites.push(
        createSite({ domain, messageId, customMessage, blockDurationDays })
      );
      await persist(
        state,
        `${domain} blocked ${describeDuration(blockDurationDays)}.`
      );
    }

    resetForm();
  } catch (error) {
    showToast(error.message);
  }
});

elements.siteList.addEventListener("click", async (event) => {
  const actionButton = event.target.closest("[data-action]");
  const card = event.target.closest("[data-site-id]");
  if (!actionButton || !card) {
    return;
  }

  const site = state.sites.find((candidate) => candidate.id === card.dataset.siteId);
  if (!site) {
    return;
  }

  const action = actionButton.dataset.action;
  if (action === "edit") {
    startEditing(site);
    return;
  }

  if (action === "remove") {
    if (!window.confirm(`Remove ${site.domain} from your quiet list?`)) {
      return;
    }

    state.sites = state.sites.filter((candidate) => candidate.id !== site.id);
    if (editingSiteId === site.id) {
      resetForm();
    }

    try {
      await persist(state, `${site.domain} removed.`);
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  if (action === "toggle") {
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
  }
});

elements.pauseActions.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-pause-minutes]");
  if (!button) {
    return;
  }

  const minutes = Number(button.dataset.pauseMinutes);
  state.pausedUntil = Date.now() + minutes * 60 * 1000;
  try {
    await persist(
      state,
      `Touch Grass paused for ${button.textContent.trim().toLowerCase()}.`
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.pauseUntilTomorrow.addEventListener("click", async () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  state.pausedUntil = tomorrow.getTime();

  try {
    await persist(state, "Touch Grass paused until tomorrow morning.");
  } catch (error) {
    showToast(error.message);
  }
});

elements.resumeButton.addEventListener("click", async () => {
  state.pausedUntil = null;
  try {
    await persist(state, "Touch Grass is protecting your attention again.");
  } catch (error) {
    showToast(error.message);
  }
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  populateMessageOptions();
  state = await loadState();
  resetForm();
  render();
  setInterval(render, 60 * 1000);
}

initialize().catch((error) => {
  console.error("Touch Grass could not initialize its settings.", error);
  showToast("Touch Grass could not load your settings. Refresh to try again.");
});
