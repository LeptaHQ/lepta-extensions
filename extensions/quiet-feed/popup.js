import {
  STATE_KEY,
  getSiteForUrl,
  sanitizeState
} from "./lib/config.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const elements = {
  masterToggle: document.querySelector("#masterToggle"),
  summaryTitle: document.querySelector("#summaryTitle"),
  summaryCopy: document.querySelector("#summaryCopy"),
  siteCard: document.querySelector("#siteCard"),
  siteMark: document.querySelector("#siteMark"),
  siteName: document.querySelector("#siteName"),
  siteToggle: document.querySelector("#siteToggle"),
  featureList: document.querySelector("#featureList"),
  unsupportedState: document.querySelector("#unsupportedState"),
  manageButton: document.querySelector("#manageButton"),
  toast: document.querySelector("#toast")
};

let state;
let currentSite;
let toastTimer;

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2200);
}

function createFeatureRow(feature, enabled) {
  const row = document.createElement("div");
  row.className = "feature-row";

  const label = document.createElement("span");
  label.textContent = feature.label;

  const toggle = document.createElement("button");
  toggle.className = "toggle";
  toggle.type = "button";
  toggle.dataset.featureId = feature.id;
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(enabled));
  toggle.setAttribute(
    "aria-label",
    `${enabled ? "Show" : "Hide"} ${feature.label}`
  );

  row.append(label, toggle);
  return row;
}

function render() {
  const activeSites = Object.values(state.sites).filter(
    (site) => site.enabled
  ).length;
  elements.masterToggle.setAttribute("aria-checked", String(state.enabled));
  elements.masterToggle.setAttribute(
    "aria-label",
    state.enabled ? "Pause Quiet Feed" : "Resume Quiet Feed"
  );
  elements.summaryTitle.textContent = state.enabled
    ? "Quiet Feed is active"
    : "Quiet Feed is paused";
  elements.summaryCopy.textContent = state.enabled
    ? `${activeSites} supported sites are being filtered`
    : "Every site is temporarily showing its original feed";

  const supported = Boolean(currentSite);
  elements.siteCard.classList.toggle("hidden", !supported);
  elements.unsupportedState.classList.toggle("hidden", supported);

  if (!currentSite) {
    return;
  }

  const siteSettings = state.sites[currentSite.id];
  elements.siteCard.style.setProperty("--site-accent", currentSite.accent);
  elements.siteCard.classList.toggle("disabled", !siteSettings.enabled);
  elements.siteMark.textContent = currentSite.name.at(0);
  elements.siteName.textContent = currentSite.name;
  elements.siteToggle.setAttribute(
    "aria-checked",
    String(siteSettings.enabled)
  );
  elements.siteToggle.setAttribute(
    "aria-label",
    `${siteSettings.enabled ? "Disable" : "Enable"} Quiet Feed on ${
      currentSite.name
    }`
  );
  elements.featureList.replaceChildren(
    ...currentSite.features.map((feature) =>
      createFeatureRow(feature, siteSettings.features[feature.id])
    )
  );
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

elements.siteToggle.addEventListener("click", async () => {
  if (!currentSite) {
    return;
  }
  const siteSettings = state.sites[currentSite.id];
  siteSettings.enabled = !siteSettings.enabled;
  try {
    await persist(
      `${currentSite.name} filtering ${
        siteSettings.enabled ? "enabled" : "disabled"
      }.`
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.featureList.addEventListener("click", async (event) => {
  const toggle = event.target.closest("[data-feature-id]");
  if (!toggle || !currentSite) {
    return;
  }

  const featureId = toggle.dataset.featureId;
  const feature = currentSite.features.find(
    (candidate) => candidate.id === featureId
  );
  if (!feature) {
    return;
  }

  const features = state.sites[currentSite.id].features;
  features[featureId] = !features[featureId];
  try {
    await persist(
      `${feature.label} ${features[featureId] ? "hidden" : "visible"}.`
    );
  } catch (error) {
    showToast(error.message);
  }
});

elements.manageButton.addEventListener("click", () => {
  void extensionApi.runtime.openOptionsPage();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    state = sanitizeState(changes[STATE_KEY].newValue);
    render();
  }
});

async function initialize() {
  const [loadedState, [activeTab]] = await Promise.all([
    loadState(),
    extensionApi.tabs.query({ active: true, currentWindow: true })
  ]);
  state = loadedState;
  currentSite = getSiteForUrl(activeTab?.url);
  render();
}

initialize().catch((error) => {
  console.error("Quiet Feed could not initialize its popup.", error);
  showToast("Quiet Feed could not load. Reopen the popup to try again.");
});
