void (async () => {
  const {
    STATE_KEY,
    getPageContext,
    getSiteForUrl,
    isPrimarySurfaceHidden,
    sanitizeState
  } = await import(chrome.runtime.getURL("lib/config.js"));

  const site = getSiteForUrl(window.location.href);
  if (!site) {
    return;
  }

  let state;
  let lastUrl = "";
  let revealedUrl = "";
  let noticeHost = null;

  function setFeatureAttributes(siteSettings) {
    for (const [featureId, enabled] of Object.entries(siteSettings.features)) {
      document.documentElement.setAttribute(
        `data-qf-${featureId}`,
        String(enabled)
      );
    }
  }

  function getNotice() {
    if (noticeHost?.isConnected) {
      return noticeHost;
    }

    noticeHost = document.createElement("div");
    noticeHost.id = "quiet-feed-notice";
    const shadow = noticeHost.attachShadow({ mode: "closed" });
    const wrapper = document.createElement("aside");
    wrapper.innerHTML = `
      <div class="mark" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="copy">
        <strong>Feed quieted</strong>
        <span>The useful parts are still here.</span>
      </div>
      <button class="reveal" type="button">Show once</button>
      <button class="settings" type="button">Manage</button>
    `;

    const style = document.createElement("style");
    style.textContent = `
      :host {
        position: fixed;
        z-index: 2147483647;
        right: 18px;
        bottom: 18px;
        color-scheme: dark;
        font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      aside {
        display: flex;
        align-items: center;
        gap: 10px;
        border: 1px solid rgba(255,255,255,.14);
        border-radius: 16px;
        padding: 9px;
        color: #f8fbff;
        background: rgba(10,14,20,.94);
        box-shadow: 0 18px 55px rgba(0,0,0,.35);
        backdrop-filter: blur(18px);
      }
      .mark {
        display: flex;
        width: 34px;
        height: 34px;
        align-items: center;
        justify-content: center;
        gap: 2px;
        border-radius: 10px;
        background: #86d7ff;
      }
      .mark i {
        display: block;
        width: 3px;
        border-radius: 99px;
        background: #071019;
      }
      .mark i:nth-child(1) { height: 8px; }
      .mark i:nth-child(2) { height: 16px; }
      .mark i:nth-child(3) { height: 11px; }
      .copy {
        display: grid;
        min-width: 145px;
        gap: 2px;
      }
      strong { font-size: 12px; }
      .copy span { color: #9ba9b8; font-size: 10px; }
      button {
        min-height: 32px;
        border: 0;
        border-radius: 9px;
        padding: 0 10px;
        color: inherit;
        font: inherit;
        font-size: 10px;
        font-weight: 750;
        cursor: pointer;
      }
      .reveal { background: rgba(255,255,255,.08); }
      .settings { color: #071019; background: #86d7ff; }
      button:hover { filter: brightness(1.12); }
      @media (max-width: 560px) {
        :host { right: 10px; bottom: 10px; left: 10px; }
        aside { justify-content: center; }
        .copy { min-width: 0; flex: 1; }
      }
    `;

    shadow.append(style, wrapper);
    wrapper.querySelector(".reveal").addEventListener("click", () => {
      revealedUrl = window.location.href;
      apply();
    });
    wrapper
      .querySelector(".settings")
      .addEventListener("click", async (event) => {
        const button = event.currentTarget;
        try {
          const response = await chrome.runtime.sendMessage({
            type: "quiet-feed:open-options"
          });
          if (!response?.ok) {
            throw new Error(
              response?.error ?? "The settings page did not open."
            );
          }
        } catch (error) {
          console.error("Quiet Feed could not open its settings.", error);
          button.textContent = "Open failed";
        }
      });
    document.documentElement.append(noticeHost);
    return noticeHost;
  }

  function updateNotice(pageContext, siteSettings, filteringEnabled) {
    const shouldShow =
      filteringEnabled &&
      isPrimarySurfaceHidden(site.id, pageContext, siteSettings);

    if (shouldShow) {
      getNotice().hidden = false;
    } else if (noticeHost) {
      noticeHost.hidden = true;
    }
  }

  function apply() {
    if (!state) {
      return;
    }

    const pageContext = getPageContext(site.id, window.location.href);
    const siteSettings = state.sites[site.id];
    const revealed = revealedUrl === window.location.href;
    const filteringEnabled =
      state.enabled && siteSettings.enabled && !revealed;

    document.documentElement.dataset.qfSite = site.id;
    document.documentElement.dataset.qfPage = pageContext;
    document.documentElement.dataset.qfEnabled = String(filteringEnabled);
    setFeatureAttributes(siteSettings);
    updateNotice(pageContext, siteSettings, filteringEnabled);
  }

  async function load() {
    const stored = await chrome.storage.local.get(STATE_KEY);
    state = sanitizeState(stored[STATE_KEY]);
    lastUrl = window.location.href;
    apply();
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STATE_KEY]?.newValue) {
      state = sanitizeState(changes[STATE_KEY].newValue);
      apply();
    }
  });

  window.addEventListener("popstate", () => {
    revealedUrl = "";
    apply();
  });
  window.addEventListener("hashchange", () => {
    revealedUrl = "";
    apply();
  });
  document.addEventListener("yt-navigate-finish", () => {
    revealedUrl = "";
    apply();
  });

  setInterval(() => {
    if (state && lastUrl !== window.location.href) {
      lastUrl = window.location.href;
      revealedUrl = "";
      apply();
    }
  }, 1000);

  await load();
})().catch((error) => {
  console.error("Quiet Feed could not initialize on this page.", error);
});
