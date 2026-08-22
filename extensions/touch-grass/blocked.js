import {
  DEFAULT_PRESET_ID,
  findSiteForUrl,
  getSiteMessage,
  getSiteShortDurationLabel,
  normalizeDomain
} from "./lib/core.js";
import { extensionApi, loadState } from "./lib/store.js";

const elements = {
  blockedDomain: document.querySelector("#blockedDomain"),
  blockedTime: document.querySelector("#blockedTime"),
  blockedMessage: document.querySelector("#blockedMessage"),
  closeButton: document.querySelector("#closeButton"),
  backButton: document.querySelector("#backButton"),
  settingsButton: document.querySelector("#settingsButton"),
  breathingOrb: document.querySelector("#breathingOrb"),
  breathingLabel: document.querySelector("#breathingLabel"),
  resetPrompt: document.querySelector("#resetPrompt")
};

const RESET_PROMPTS = [
  "Write down the next tiny action. Make it almost too easy.",
  "One slow breath is enough to interrupt autopilot.",
  "Stand up, look away from the screen, and let your eyes reset.",
  "Ask yourself: what did I mean to do before I opened this?",
  "Nothing urgent is hiding here. Give yourself ten quiet seconds."
];

const query = new URLSearchParams(window.location.search);
const siteId = query.get("site");
const fallbackDomain = query.get("domain");
let breathingTimer;
let breathingStep = 0;

function pickResetPrompt(domain) {
  const score = [...domain].reduce((total, character) => total + character.charCodeAt(0), 0);
  return RESET_PROMPTS[score % RESET_PROMPTS.length];
}

async function closeCurrentTab() {
  try {
    const tab = await extensionApi.tabs.getCurrent();
    if (tab?.id) {
      await extensionApi.tabs.remove(tab.id);
      return;
    }
  } catch (error) {
    console.error("Touch Grass could not close the current tab.", error);
  }

  window.close();
}

function stopBreathingGuide() {
  clearInterval(breathingTimer);
  breathingTimer = null;
  breathingStep = 0;
  elements.breathingOrb.classList.remove("guiding");
  elements.breathingLabel.textContent = "Again?";
}

function startBreathingGuide() {
  if (breathingTimer) {
    stopBreathingGuide();
    return;
  }

  breathingStep = 0;
  elements.breathingOrb.classList.add("guiding");
  elements.breathingLabel.textContent = "Inhale";

  breathingTimer = setInterval(() => {
    breathingStep += 1;
    elements.breathingLabel.textContent =
      breathingStep % 2 === 0 ? "Inhale" : "Exhale";

    if (breathingStep >= 8) {
      stopBreathingGuide();
    }
  }, 4000);
}

elements.closeButton.addEventListener("click", () => {
  void closeCurrentTab();
});

elements.backButton.addEventListener("click", () => {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    void closeCurrentTab();
  }
});

elements.settingsButton.addEventListener("click", () => {
  void extensionApi.runtime.openOptionsPage();
});

elements.breathingOrb.addEventListener("click", startBreathingGuide);

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    void closeCurrentTab();
  }
});

async function initialize() {
  const state = await loadState();
  const fallbackUrl = fallbackDomain ? `https://${fallbackDomain}` : "";
  const site =
    state.sites.find((candidate) => candidate.id === siteId) ??
    (fallbackUrl ? findSiteForUrl(state.sites, fallbackUrl) : null);

  let domain = site?.domain ?? "this website";
  try {
    domain = site?.domain ?? normalizeDomain(fallbackDomain ?? "");
  } catch {
    // The generic label remains when the redirect metadata is unavailable.
  }

  elements.blockedDomain.textContent = domain;
  elements.blockedTime.textContent = site
    ? getSiteShortDurationLabel(site)
    : "Active";
  elements.blockedMessage.textContent = getSiteMessage(
    site ?? { messageId: DEFAULT_PRESET_ID }
  );
  elements.resetPrompt.textContent = pickResetPrompt(domain);
  document.title = `Nope — ${domain}`;
}

initialize().catch((error) => {
  console.error("Touch Grass could not load this site's message.", error);
});
