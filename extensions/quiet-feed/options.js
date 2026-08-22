import {
  SITE_DEFINITIONS,
  STATE_KEY,
  countEnabledFeatures,
  createDefaultState,
  sanitizeState
} from "./lib/config.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  statusPill: document.querySelector("#statusPill"),
  statusLabel: document.querySelector("#statusLabel"),
  siteCount: document.querySelector("#siteCount"),
  featureCount: document.querySelector("#featureCount"),
  masterTitle: document.querySelector("#masterTitle"),
  masterCopy: document.querySelector("#masterCopy"),
  masterToggle: document.querySelector("#masterToggle"),
  resetButton: document.querySelector("#resetButton"),
  quietAllButton: document.querySelector("#quietAllButton"),
  siteGrid: document.querySelector("#siteGrid"),
  toast: document.querySelector("#toast")
};

let state;
let toastTimer;

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2500);
}

function createToggle(checked, action, label) {
  const toggle = document.createElement("button");
  toggle.className = "toggle";
  toggle.type = "button";
  toggle.dataset.action = action;
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(checked));
  toggle.setAttribute("aria-label", label);
  return toggle;
}

function createSitePanel(site) {
  const siteSettings = state.sites[site.id];
  const panel = document.createElement("article");
  panel.className = `site-panel${siteSettings.enabled ? "" : " disabled"}`;
  panel.dataset.siteId = site.id;
  panel.style.setProperty("--site-accent", site.accent);

  const heading = document.createElement("div");
  heading.className = "site-heading";

  const icon = document.createElement("span");
  icon.className = "site-icon";
  icon.textContent = site.name.at(0);

  const identity = document.createElement("div");
  const name = document.createElement("h3");
  name.textContent = site.name;
  const domain = document.createElement("p");
  domain.textContent = site.domain;
  identity.append(name, domain);

  const siteToggle = createToggle(
    siteSettings.enabled,
    "toggle-site",
    `${siteSettings.enabled ? "Disable" : "Enable"} ${site.name}`
  );
  heading.append(icon, identity, siteToggle);

  const featureList = document.createElement("div");
  featureList.className = "site-features";

  for (const feature of site.features) {
    const row = document.createElement("div");
    row.className = "feature-row";

    const copy = document.createElement("div");
    copy.className = "feature-copy";
    const label = document.createElement("strong");
    label.textContent = feature.label;
    const description = document.createElement("span");
    description.textContent = feature.description;
    copy.append(label, description);

    const featureToggle = createToggle(
      siteSettings.features[feature.id],
      "toggle-feature",
      `${siteSettings.features[feature.id] ? "Show" : "Hide"} ${
        feature.label
      }`
    );
    featureToggle.dataset.featureId = feature.id;
    row.append(copy, featureToggle);
    featureList.append(row);
  }

  panel.append(heading, featureList);
  return panel;
}

function render() {
  const featureCount = countEnabledFeatures(state);
  elements.statusPill.classList.toggle("paused", !state.enabled);
  elements.statusLabel.textContent = state.enabled
    ? "Filtering active"
    : "Filtering paused";
  elements.siteCount.textContent = String(SITE_DEFINITIONS.length);
  elements.featureCount.textContent = String(featureCount);
  elements.masterTitle.textContent = state.enabled
    ? "Quiet Feed is active"
    : "Quiet Feed is paused";
  elements.masterCopy.textContent = state.enabled
    ? "Changes apply instantly in every open tab."
    : "Every supported site is temporarily showing its original feed.";
  elements.masterToggle.setAttribute("aria-checked", String(state.enabled));
  elements.masterToggle.setAttribute(
    "aria-label",
    state.enabled ? "Pause Quiet Feed" : "Resume Quiet Feed"
  );
  elements.siteGrid.replaceChildren(...SITE_DEFINITIONS.map(createSitePanel));
}

async function persist(message) {
  state = await saveState(state);
  render();
  showToast(message);
}

elements.masterToggle.addEventListener("click", async () => {
  state.enabled = !state.enabled;
  try {
    await persist(state.enabled ? "Quiet Feed resumed." : "Quiet Feed paused.");
  } catch (error) {
    showToast(error.message);
  }
});

elements.siteGrid.addEventListener("click", async (event) => {
  const actionButton = event.target.closest("[data-action]");
  const panel = event.target.closest("[data-site-id]");
  if (!actionButton || !panel) {
    return;
  }

  const site = SITE_DEFINITIONS.find(
    (candidate) => candidate.id === panel.dataset.siteId
  );
  if (!site) {
    return;
  }

  const siteSettings = state.sites[site.id];
  if (actionButton.dataset.action === "toggle-site") {
    siteSettings.enabled = !siteSettings.enabled;
    try {
      await persist(
        `${site.name} filtering ${
          siteSettings.enabled ? "enabled" : "disabled"
        }.`
      );
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  if (actionButton.dataset.action === "toggle-feature") {
    const feature = site.features.find(
      (candidate) => candidate.id === actionButton.dataset.featureId
    );
    if (!feature) {
      return;
    }

    siteSettings.features[feature.id] = !siteSettings.features[feature.id];
    try {
      await persist(
        `${site.name}: ${feature.label} ${
          siteSettings.features[feature.id] ? "hidden" : "visible"
        }.`
      );
    } catch (error) {
      showToast(error.message);
    }
  }
});

elements.resetButton.addEventListener("click", async () => {
  state = createDefaultState();
  try {
    await persist("Default filters restored.");
  } catch (error) {
    showToast(error.message);
  }
});

elements.quietAllButton.addEventListener("click", async () => {
  state.enabled = true;
  for (const site of SITE_DEFINITIONS) {
    state.sites[site.id].enabled = true;
    for (const feature of site.features) {
      state.sites[site.id].features[feature.id] = true;
    }
  }
  try {
    await persist("Every supported surface is now quiet.");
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
  state = await loadState();
  render();
}

initialize().catch((error) => {
  console.error("Quiet Feed could not initialize its settings.", error);
  showToast("Quiet Feed could not load. Refresh to try again.");
});
