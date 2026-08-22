if (!globalThis.__pageNotesContentV4) {
  Object.defineProperty(globalThis, "__pageNotesContentV4", {
    value: true,
    configurable: true
  });

  let contentReady = false;
  let contentError = "";
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      sender.id !== chrome.runtime.id ||
      message?.type !== "page-notes:get-content-status"
    ) {
      return false;
    }
    sendResponse({
      ok: true,
      version: 4,
      ready: contentReady,
      error: contentError
    });
    return false;
  });

  function clearLegacyHighlightRegistry() {
    for (const name of [
      "page-notes-amber",
      "page-notes-cobalt",
      "page-notes-rose",
      "page-notes-mint"
    ]) {
      globalThis.CSS?.highlights?.delete(name);
    }
  }
  clearLegacyHighlightRegistry();
  document.documentElement
    .querySelectorAll(
      ':scope > page-notes-overlay-root, :scope > page-notes-marker-root, :scope > page-notes-toast-root, :scope > div[data-page-notes-owned]:not([data-page-notes-surface])'
    )
    .forEach((element) => element.remove());

  void (async () => {
    const {
      STATE_KEY,
      createTextQuoteAnchor,
      decideTextQuoteAnchor,
      getPageApplicationPlan,
      getPageIdentity,
      sanitizeState
    } = await import(chrome.runtime.getURL("lib/core.js"));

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
    const MAX_RENDER_RECTS = 2_000;
    const RETRY_DELAYS = [500, 1_500, 4_000, 10_000];
    const RESOLUTION_REFRESH_DELAY = 10 * 60 * 1_000;
    const DOCUMENT_TOKEN = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `document-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    let state;
    let identity;
    let lastUrl = window.location.href;
    let markerHost;
    let markerButton;
    let toastHost;
    let toastText;
    let toastTimer;
    let overlayHost;
    let overlayLayer;
    let activeRanges = [];
    let geometryFrame;
    let applyTimer;
    let applyGeneration = 0;
    let mutationTimer;
    let mutationObserver;
    let layoutObserver;
    let retryTimers = [];
    let trackedHighlightCount = 0;

    function markOwned(element, surface) {
      element.setAttribute("data-page-notes-owned", "");
      element.setAttribute("data-page-notes-surface", surface);
      return element;
    }

    function setImportantStyle(element, property, value) {
      element.style.setProperty(property, value, "important");
    }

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
      const indexedSelection = normalizeSelectionText(
        index.text.slice(start, end)
      );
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
        scheduleGeometryRender();
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(() => scheduleApply(0), 450);
      });
      mutationObserver.observe(document.documentElement, {
        attributeFilter: [
          "aria-hidden",
          "class",
          "hidden",
          "open",
          "style"
        ],
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true
      });
    }

    function updateLayoutObserver() {
      layoutObserver?.disconnect();
      layoutObserver = null;
      if (!activeRanges.length) {
        return;
      }

      layoutObserver = new ResizeObserver(scheduleGeometryRender);
      const observed = new Set([
        document.documentElement,
        document.body,
        ...activeRanges.flatMap(({ range }) => [
          range.startContainer.parentElement,
          range.endContainer.parentElement
        ])
      ]);
      for (const element of observed) {
        if (element) {
          layoutObserver.observe(element);
        }
      }
    }

    function ensureMarker() {
      if (markerHost?.isConnected) {
        return markerButton;
      }

      markerHost = markOwned(
        document.createElement("div"),
        "marker"
      );
      setImportantStyle(markerHost, "all", "initial");
      setImportantStyle(markerHost, "position", "fixed");
      setImportantStyle(markerHost, "z-index", "2147483646");
      setImportantStyle(markerHost, "right", "16px");
      setImportantStyle(markerHost, "bottom", "16px");
      const shadow = markerHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host {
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

      toastHost = markOwned(document.createElement("div"), "toast");
      setImportantStyle(toastHost, "all", "initial");
      setImportantStyle(toastHost, "position", "fixed");
      setImportantStyle(toastHost, "z-index", "2147483647");
      setImportantStyle(toastHost, "right", "16px");
      setImportantStyle(toastHost, "bottom", "62px");
      const shadow = toastHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host {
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

    function ensureOverlay() {
      if (overlayHost?.isConnected) {
        return overlayLayer;
      }

      overlayHost = markOwned(
        document.createElement("div"),
        "overlay"
      );
      setImportantStyle(overlayHost, "all", "initial");
      setImportantStyle(overlayHost, "position", "fixed");
      setImportantStyle(overlayHost, "inset", "0");
      setImportantStyle(overlayHost, "width", "100vw");
      setImportantStyle(overlayHost, "height", "100vh");
      setImportantStyle(overlayHost, "overflow", "hidden");
      setImportantStyle(overlayHost, "pointer-events", "none");
      setImportantStyle(overlayHost, "z-index", "2147483645");
      setImportantStyle(overlayHost, "contain", "strict");

      const shadow = overlayHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host { color-scheme: light; pointer-events: none; }
        .layer {
          position: fixed;
          inset: 0;
          overflow: hidden;
          pointer-events: none;
        }
        .mark {
          position: fixed;
          border-radius: 2px;
          pointer-events: none;
          mix-blend-mode: multiply;
        }
        .amber {
          background: rgba(247, 193, 72, .48);
          box-shadow: inset 0 -2px rgba(178, 112, 0, .7);
        }
        .cobalt {
          background: rgba(70, 116, 220, .31);
          box-shadow: inset 0 -2px rgba(31, 74, 171, .72);
        }
        .rose {
          background: rgba(224, 107, 127, .31);
          box-shadow: inset 0 -2px rgba(164, 55, 78, .7);
        }
        .mint {
          background: rgba(75, 184, 148, .28);
          box-shadow: inset 0 -2px rgba(32, 129, 98, .7);
        }
      `;
      overlayLayer = document.createElement("div");
      overlayLayer.className = "layer";
      shadow.append(style, overlayLayer);
      document.documentElement.append(overlayHost);
      return overlayLayer;
    }

    function clearRenderedHighlights() {
      activeRanges = [];
      cancelAnimationFrame(geometryFrame);
      layoutObserver?.disconnect();
      layoutObserver = null;
      overlayHost?.remove();
      overlayHost = null;
      overlayLayer = null;
    }

    function renderGeometry() {
      clearLegacyHighlightRegistry();
      geometryFrame = undefined;
      if (!activeRanges.length) {
        clearRenderedHighlights();
        return;
      }

      const layer = ensureOverlay();
      const marks = [];
      let measuredRectangles = 0;
      let rectangleOverflow = false;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;

      for (const item of activeRanges) {
        for (const rect of item.range.getClientRects()) {
          measuredRectangles += 1;
          if (measuredRectangles > MAX_RENDER_RECTS) {
            rectangleOverflow = true;
            continue;
          }
          if (
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.right <= 0 ||
            rect.bottom <= 0 ||
            rect.left >= viewportWidth ||
            rect.top >= viewportHeight
          ) {
            continue;
          }

          const mark = document.createElement("span");
          mark.className = `mark ${item.color}`;
          mark.style.left = `${Math.max(0, rect.left).toFixed(2)}px`;
          mark.style.top = `${Math.max(0, rect.top).toFixed(2)}px`;
          mark.style.width = `${Math.min(
            rect.right,
            viewportWidth
          ) - Math.max(0, rect.left)}px`;
          mark.style.height = `${Math.min(
            rect.bottom,
            viewportHeight
          ) - Math.max(0, rect.top)}px`;
          marks.push(mark);
        }
      }

      layer.replaceChildren(...marks);
      if (rectangleOverflow) {
        scheduleApply(0);
      }
    }

    function scheduleGeometryRender() {
      if (!activeRanges.length || geometryFrame !== undefined) {
        return;
      }
      geometryFrame = requestAnimationFrame(renderGeometry);
    }

    async function reportDocumentResolutions(pageKey, highlights, decisions) {
      const currentPageKey = getPageIdentity(
        window.location.href,
        document.title
      ).pageKey;
      if (currentPageKey !== pageKey) {
        return false;
      }

      const response = await chrome.runtime.sendMessage({
        type: "page-notes:report-document-resolutions",
        documentToken: DOCUMENT_TOKEN,
        pageKey,
        checkedAt: Date.now(),
        resolutions: highlights.map((entry) => {
          const decision = decisions.get(entry.id);
          const status = decision?.status ?? "unresolved";
          return {
            id: entry.id,
            status,
            reason: status === "unresolved" ? decision?.reason : ""
          };
        })
      });
      if (!response?.ok) {
        throw new Error(
          response?.error || "Highlight status could not be reported."
        );
      }
      return true;
    }

    async function applyHighlights() {
      clearLegacyHighlightRegistry();
      if (!state) {
        return;
      }

      const generation = ++applyGeneration;
      const plan = getPageApplicationPlan(
        state.entries,
        identity,
        window.location.href,
        document.title
      );
      if (plan.identityChanged) {
        clearRenderedHighlights();
        updateMarker(0);
      }
      identity = plan.identity;
      lastUrl = window.location.href;
      const applicationPageKey = identity.pageKey;
      trackedHighlightCount = plan.highlights.length;

      updateMutationObserver(plan.highlights.length > 0);
      updateMarker(plan.pageEntries.length);

      const decisions = new Map();
      const nextRanges = [];
      let remainingRectangleBudget = MAX_RENDER_RECTS;
      if (plan.highlights.length) {
        const index = collectTextIndex();

        for (const entry of plan.highlights) {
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
          const rectangleCount = [...range.getClientRects()].length;
          if (rectangleCount > remainingRectangleBudget) {
            decisions.set(entry.id, {
              status: "unresolved",
              reason: "too-many-rectangles"
            });
            continue;
          }
          remainingRectangleBudget -= rectangleCount;
          nextRanges.push({ range, color: entry.color });
        }
      }

      const latestPageKey = getPageIdentity(
        window.location.href,
        document.title
      ).pageKey;
      if (
        generation !== applyGeneration ||
        latestPageKey !== applicationPageKey
      ) {
        clearRenderedHighlights();
        scheduleApply(0);
        return;
      }

      activeRanges = nextRanges;
      updateLayoutObserver();
      if (activeRanges.length) {
        renderGeometry();
      } else {
        clearRenderedHighlights();
      }
      clearLegacyHighlightRegistry();
      await reportDocumentResolutions(
        applicationPageKey,
        plan.highlights,
        decisions
      );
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

    function handlePossibleNavigation() {
      clearLegacyHighlightRegistry();
      if (lastUrl === window.location.href) {
        return;
      }
      lastUrl = window.location.href;
      clearRenderedHighlights();
      updateMarker(0);
      scheduleApply(0);
      scheduleRetries();
    }

    function handlePageShow() {
      handlePossibleNavigation();
      scheduleApply(0);
      scheduleRetries();
    }

    function handlePageHide() {
      const pageKey =
        identity?.pageKey ??
        getPageIdentity(window.location.href, document.title).pageKey;
      void reportDocumentResolutions(pageKey, [], new Map()).catch((error) => {
        console.error("Page Notes could not clear document status.", error);
      });
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        scheduleApply(0);
      }
    }

    async function reloadState() {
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
      await reloadState();
      return response.entry;
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id) {
        return false;
      }

      if (message?.type === "page-notes:get-render-status") {
        sendResponse({
          ok: true,
          pageKey: identity?.pageKey ?? null,
          highlightCount: activeRanges.length,
          rectangleCount: overlayLayer?.childElementCount ?? 0,
          firstRectangleTop: overlayLayer?.firstElementChild
            ? Number.parseFloat(overlayLayer.firstElementChild.style.top)
            : null
        });
        return false;
      }
      if (message?.type !== "page-notes:capture-selection-v4") {
        return false;
      }

      void captureSelection(message.expectedText)
        .then((entry) =>
          sendResponse({ ok: true, contentVersion: 4, entry })
        )
        .catch((error) => {
          showToast(error.message, true);
          sendResponse({
            ok: false,
            contentVersion: 4,
            error: error.message
          });
        });
      return true;
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[STATE_KEY]?.newValue) {
        state = sanitizeState(changes[STATE_KEY].newValue);
        scheduleApply();
      }
    });

    window.addEventListener("scroll", scheduleGeometryRender, {
      capture: true,
      passive: true
    });
    window.addEventListener("resize", scheduleGeometryRender, { passive: true });
    window.addEventListener("load", scheduleGeometryRender, {
      capture: true,
      passive: true
    });
    document.addEventListener("transitionend", scheduleGeometryRender, true);
    document.addEventListener("animationend", scheduleGeometryRender, true);
    document.fonts?.addEventListener("loadingdone", scheduleGeometryRender);
    window.visualViewport?.addEventListener(
      "scroll",
      scheduleGeometryRender,
      { passive: true }
    );
    window.visualViewport?.addEventListener(
      "resize",
      scheduleGeometryRender,
      { passive: true }
    );
    window.addEventListener("popstate", handlePossibleNavigation);
    window.addEventListener("hashchange", handlePossibleNavigation);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.navigation?.addEventListener(
      "currententrychange",
      handlePossibleNavigation
    );

    setInterval(handlePossibleNavigation, 250);
    setInterval(() => {
      if (trackedHighlightCount > 0) {
        scheduleApply(0);
      }
    }, RESOLUTION_REFRESH_DELAY);
    await reloadState();
    contentReady = true;
    try {
      await chrome.runtime.sendMessage({ type: "page-notes:content-ready" });
    } catch (error) {
      console.error("Page Notes could not confirm content readiness.", error);
    }
  })().catch((error) => {
    contentError = error.message || "Page Notes could not initialize.";
    console.error("Page Notes could not initialize on this page.", error);
  });
}
