void (async () => {
  const {
    COLORS,
    STATE_KEY,
    createTextQuoteAnchor,
    decideTextQuoteAnchor,
    getEntriesForPage,
    getPageIdentity,
    sanitizeState
  } = await import(chrome.runtime.getURL("lib/core.js"));

  const HIGHLIGHT_NAMES = new Map(
    COLORS.map((color) => [color.id, `page-notes-${color.id}`])
  );
  const EXCLUDED_TAGS = new Set([
    "BUTTON",
    "CANVAS",
    "CODE",
    "INPUT",
    "KBD",
    "MATH",
    "NOSCRIPT",
    "OPTION",
    "PRE",
    "SAMP",
    "SCRIPT",
    "SELECT",
    "STYLE",
    "SVG",
    "TEMPLATE",
    "TEXTAREA"
  ]);
  const MAX_CORPUS_LENGTH = 2_000_000;
  const RETRY_DELAYS = [500, 1_500, 4_000, 10_000];

  let state;
  let identity;
  let lastUrl = window.location.href;
  let markerHost;
  let markerButton;
  let toastHost;
  let toastText;
  let toastTimer;
  let applyTimer;
  let mutationTimer;
  let mutationObserver;
  let retryTimers = [];

  function isExcludedTextNode(node) {
    let element = node.parentElement;
    while (element) {
      if (
        EXCLUDED_TAGS.has(element.tagName) ||
        element.hasAttribute("data-page-notes-owned") ||
        element.hidden ||
        element.getAttribute("aria-hidden") === "true"
      ) {
        return true;
      }
      if (
        element.hasAttribute("contenteditable") &&
        element.getAttribute("contenteditable") !== "false"
      ) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  function collectTextIndex() {
    if (!document.body) {
      return { text: "", segments: [], truncated: false };
    }

    const segments = [];
    const textParts = [];
    let length = 0;
    let truncated = false;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          return node.data && !isExcludedTextNode(node)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (length + node.data.length > MAX_CORPUS_LENGTH) {
        truncated = true;
        break;
      }

      segments.push({
        node,
        start: length,
        end: length + node.data.length
      });
      textParts.push(node.data);
      length += node.data.length;
    }

    return {
      text: textParts.join(""),
      segments,
      truncated
    };
  }

  function normalizeSelectionText(value) {
    return String(value ?? "").trim().replace(/\s+/g, " ");
  }

  function getSelectionOffsets(index, range) {
    const selectedSegments = index.segments.filter((segment) => {
      try {
        return range.intersectsNode(segment.node);
      } catch {
        return false;
      }
    });
    if (!selectedSegments.length) {
      throw new Error(
        "That selection is inside an editable or unsupported page control."
      );
    }

    const first = selectedSegments[0];
    const last = selectedSegments.at(-1);
    const start =
      range.startContainer === first.node
        ? first.start + range.startOffset
        : first.start;
    const end =
      range.endContainer === last.node
        ? last.start + range.endOffset
        : last.end;
    const indexedSelection = normalizeSelectionText(index.text.slice(start, end));
    const browserSelection = normalizeSelectionText(range.toString());

    if (!indexedSelection || indexedSelection !== browserSelection) {
      throw new Error(
        "Select ordinary article text without editable fields or code blocks."
      );
    }

    return { start, end };
  }

  function getRangeForOffsets(index, start, end) {
    const startSegment = index.segments.find(
      (segment) => start >= segment.start && start < segment.end
    );
    const endSegment = index.segments.find(
      (segment) => end > segment.start && end <= segment.end
    );
    if (!startSegment || !endSegment) {
      return null;
    }

    const range = document.createRange();
    range.setStart(startSegment.node, start - startSegment.start);
    range.setEnd(endSegment.node, end - endSegment.start);
    return range;
  }

  function mutationTouchesPage(mutation) {
    const targetElement =
      mutation.target.nodeType === Node.ELEMENT_NODE
        ? mutation.target
        : mutation.target.parentElement;
    if (targetElement?.closest?.("[data-page-notes-owned]")) {
      return false;
    }

    const changedNodes = [
      ...(mutation.addedNodes ?? []),
      ...(mutation.removedNodes ?? [])
    ];
    return (
      mutation.type === "characterData" ||
      changedNodes.length === 0 ||
      changedNodes.some(
        (node) =>
          node.nodeType !== Node.ELEMENT_NODE ||
          !node.hasAttribute("data-page-notes-owned")
      )
    );
  }

  function updateMutationObserver(shouldObserve) {
    if (!shouldObserve) {
      mutationObserver?.disconnect();
      mutationObserver = null;
      clearTimeout(mutationTimer);
      return;
    }
    if (mutationObserver) {
      return;
    }

    mutationObserver = new MutationObserver((mutations) => {
      if (!mutations.some(mutationTouchesPage)) {
        return;
      }
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => scheduleApply(0), 450);
    });
    mutationObserver.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function ensureMarker() {
    if (markerHost?.isConnected) {
      return markerButton;
    }

    markerHost = document.createElement("div");
    markerHost.setAttribute("data-page-notes-owned", "");
    const shadow = markerHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host {
        position: fixed;
        z-index: 2147483646;
        right: 16px;
        bottom: 16px;
        color-scheme: light;
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      button {
        display: inline-flex;
        min-width: 40px;
        height: 36px;
        align-items: center;
        justify-content: center;
        gap: 7px;
        border: 1px solid rgba(255,255,255,.28);
        border-radius: 12px;
        padding: 0 11px;
        color: #fff8e8;
        background: #153c8c;
        box-shadow: 0 12px 34px rgba(19,39,85,.26);
        font: inherit;
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
      }
      button:hover { background: #1c4bad; transform: translateY(-1px); }
      button:focus-visible { outline: 3px solid rgba(240,181,58,.7); outline-offset: 3px; }
      .pin {
        position: relative;
        width: 9px;
        height: 12px;
        border-radius: 6px 6px 3px 3px;
        background: #f0b53a;
        transform: rotate(10deg);
      }
      .pin::after {
        position: absolute;
        left: 4px;
        top: 10px;
        width: 1px;
        height: 5px;
        background: #f0b53a;
        content: "";
      }
    `;
    markerButton = document.createElement("button");
    markerButton.type = "button";
    const pin = document.createElement("span");
    pin.className = "pin";
    pin.setAttribute("aria-hidden", "true");
    const count = document.createElement("span");
    count.className = "count";
    markerButton.append(pin, count);
    markerButton.addEventListener("click", async () => {
      try {
        const response = await chrome.runtime.sendMessage({
          type: "page-notes:open-notebook"
        });
        if (!response?.ok) {
          throw new Error(response?.error || "The notebook did not open.");
        }
      } catch (error) {
        showToast(error.message, true);
      }
    });
    shadow.append(style, markerButton);
    document.documentElement.append(markerHost);
    return markerButton;
  }

  function updateMarker(count) {
    const shouldShow = state.settings.showMarker && count > 0;
    if (!shouldShow) {
      markerHost?.remove();
      markerHost = null;
      markerButton = null;
      return;
    }

    const button = ensureMarker();
    button.querySelector(".count").textContent = String(count);
    button.setAttribute(
      "aria-label",
      `Open Page Notes notebook, ${count} ${
        count === 1 ? "entry" : "entries"
      } for this page or site`
    );
    button.title = `${count} Page Notes ${count === 1 ? "entry" : "entries"}`;
  }

  function ensureToast() {
    if (toastHost?.isConnected) {
      return;
    }

    toastHost = document.createElement("div");
    toastHost.setAttribute("data-page-notes-owned", "");
    const shadow = toastHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host {
        position: fixed;
        z-index: 2147483647;
        right: 16px;
        bottom: 62px;
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      div {
        max-width: min(320px, calc(100vw - 32px));
        border: 1px solid rgba(255,255,255,.2);
        border-radius: 12px;
        padding: 10px 13px;
        color: #fff8e8;
        background: #153c8c;
        box-shadow: 0 14px 40px rgba(19,39,85,.3);
        font-size: 12px;
        font-weight: 700;
        line-height: 1.4;
      }
      div.error { background: #8b2e3e; }
    `;
    toastText = document.createElement("div");
    toastText.setAttribute("role", "status");
    toastText.setAttribute("aria-live", "polite");
    shadow.append(style, toastText);
    document.documentElement.append(toastHost);
  }

  function showToast(message, isError = false) {
    clearTimeout(toastTimer);
    ensureToast();
    toastText.textContent = message;
    toastText.classList.toggle("error", isError);
    toastHost.hidden = false;
    toastTimer = setTimeout(() => {
      if (toastHost) {
        toastHost.hidden = true;
      }
    }, 3_000);
  }

  function clearOwnedHighlights() {
    if (!globalThis.CSS?.highlights) {
      return;
    }
    for (const name of HIGHLIGHT_NAMES.values()) {
      CSS.highlights.delete(name);
    }
  }

  async function reportResolutions(entries, decisions) {
    const updates = entries
      .map((entry) => {
        const decision = decisions.get(entry.id);
        const status = decision?.status ?? "unresolved";
        const reason = status === "unresolved" ? decision?.reason : "";
        if (
          entry.resolution?.status === status &&
          entry.resolution?.reason === reason
        ) {
          return null;
        }
        return { id: entry.id, status, reason };
      })
      .filter(Boolean);

    if (!updates.length) {
      return;
    }

    const response = await chrome.runtime.sendMessage({
      type: "page-notes:update-highlight-resolutions",
      pageKey: identity.pageKey,
      updates
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Highlight status could not be updated.");
    }
  }

  async function applyHighlights() {
    clearOwnedHighlights();
    const pageEntries = getEntriesForPage(state.entries, identity);
    const highlights = pageEntries.filter(
      (entry) =>
        entry.kind === "highlight" && entry.pageKey === identity.pageKey
    );
    updateMutationObserver(highlights.length > 0);
    updateMarker(pageEntries.length);

    if (!highlights.length) {
      return;
    }

    const decisions = new Map();
    if (
      !globalThis.CSS?.highlights ||
      typeof globalThis.Highlight !== "function"
    ) {
      for (const entry of highlights) {
        decisions.set(entry.id, {
          status: "unresolved",
          reason: "highlight-api-unavailable"
        });
      }
      await reportResolutions(highlights, decisions);
      return;
    }

    const index = collectTextIndex();
    const rangesByColor = new Map(COLORS.map((color) => [color.id, []]));

    for (const entry of highlights) {
      const decision = decideTextQuoteAnchor(index.text, entry.anchor);
      decisions.set(entry.id, decision);
      if (decision.status !== "resolved") {
        continue;
      }

      const range = getRangeForOffsets(index, decision.start, decision.end);
      if (!range) {
        decisions.set(entry.id, {
          status: "unresolved",
          reason: index.truncated ? "page-too-large" : "range-unavailable"
        });
        continue;
      }
      if (range.toString() !== entry.anchor.exact) {
        decisions.set(entry.id, {
          status: "unresolved",
          reason: "excluded-content-boundary"
        });
        continue;
      }
      rangesByColor.get(entry.color)?.push(range);
    }

    for (const [color, ranges] of rangesByColor) {
      if (ranges.length) {
        CSS.highlights.set(
          HIGHLIGHT_NAMES.get(color),
          new Highlight(...ranges)
        );
      }
    }

    await reportResolutions(highlights, decisions);
  }

  function scheduleApply(delay = 80) {
    clearTimeout(applyTimer);
    applyTimer = setTimeout(() => {
      void applyHighlights().catch((error) => {
        console.error("Page Notes could not apply highlights.", error);
      });
    }, delay);
  }

  function scheduleRetries() {
    retryTimers.forEach(clearTimeout);
    retryTimers = RETRY_DELAYS.map((delay) =>
      setTimeout(() => scheduleApply(0), delay)
    );
  }

  async function load() {
    identity = getPageIdentity(window.location.href, document.title);
    const stored = await chrome.storage.local.get(STATE_KEY);
    state = sanitizeState(stored[STATE_KEY]);
    scheduleApply(0);
    scheduleRetries();
  }

  async function captureSelection(expectedText) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
      throw new Error("Select some page text, then try again.");
    }

    const range = selection.getRangeAt(0);
    const selectedText = normalizeSelectionText(selection.toString());
    if (!selectedText) {
      throw new Error("Select some page text, then try again.");
    }
    if (
      expectedText &&
      normalizeSelectionText(expectedText) !== selectedText
    ) {
      throw new Error("The page selection changed before it could be saved.");
    }

    const index = collectTextIndex();
    const offsets = getSelectionOffsets(index, range);
    const anchor = createTextQuoteAnchor(index.text, offsets.start, offsets.end);
    const currentIdentity = getPageIdentity(
      window.location.href,
      document.title
    );
    const response = await chrome.runtime.sendMessage({
      type: "page-notes:create-highlight",
      url: currentIdentity.url,
      title: currentIdentity.title,
      anchor,
      color: "amber",
      category: "reference"
    });
    if (!response?.ok) {
      throw new Error(response?.error || "The highlight could not be saved.");
    }

    showToast("Highlight saved to this page.");
    await load();
    return response.entry;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      sender.id !== chrome.runtime.id ||
      message?.type !== "page-notes:capture-selection"
    ) {
      return false;
    }

    void captureSelection(message.expectedText)
      .then((entry) => sendResponse({ ok: true, entry }))
      .catch((error) => {
        showToast(error.message, true);
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STATE_KEY]?.newValue) {
      state = sanitizeState(changes[STATE_KEY].newValue);
      scheduleApply();
    }
  });

  window.addEventListener("popstate", () => {
    void load().catch((error) => {
      console.error("Page Notes could not follow page navigation.", error);
    });
  });

  setInterval(() => {
    if (lastUrl === window.location.href) {
      return;
    }
    lastUrl = window.location.href;
    void load().catch((error) => {
      console.error("Page Notes could not follow page navigation.", error);
    });
  }, 2_000);

  await load();
})().catch((error) => {
  console.error("Page Notes could not initialize on this page.", error);
});
