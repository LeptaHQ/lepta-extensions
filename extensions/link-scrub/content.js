void (async () => {
  const {
    cleanUrl,
    createHostnameExclusionMatcher,
    createTrackingParameterMatcher,
    isUrlExcluded
  } = globalThis.LinkScrubCore ?? {};
  const {
    STATE_KEY,
    getSettingsFingerprint,
    sanitizeState
  } = globalThis.LinkScrubState ?? {};

  if (!cleanUrl || !sanitizeState) {
    throw new Error("Link Scrub content runtimes are unavailable.");
  }

  let state;
  let settingsFingerprint = "";
  let addressReport = null;
  let lastObservedUrl = window.location.href;
  let pageRemovedCount = 0;
  let flushScheduled = false;
  let addressQueue = Promise.resolve();
  let trackingParameterMatcher = null;
  let hostnameExclusionMatcher = null;
  let currentPageExcluded = false;

  const pendingAnchors = new Set();
  const ANCHOR_BATCH_SIZE = 250;

  function isCurrentPageExcluded() {
    return currentPageExcluded;
  }

  function compileSettings() {
    trackingParameterMatcher = createTrackingParameterMatcher(
      state.customParameters
    );
    hostnameExclusionMatcher = createHostnameExclusionMatcher(
      state.excludedHostnames
    );
    currentPageExcluded = isUrlExcluded(
      window.location.href,
      hostnameExclusionMatcher
    );
  }

  function createAddressAnalysis(rawUrl) {
    return cleanUrl(rawUrl, {
      parameterMatcher: trackingParameterMatcher,
      isHostnameExcluded: hostnameExclusionMatcher
    });
  }

  function setAddressReport(rawUrl, result) {
    addressReport = {
      originalUrl: rawUrl,
      cleanUrl: result.url,
      removedParameters: [...result.removedParameters],
      removedCount: result.removedCount,
      eligible: result.eligible,
      reason: result.reason
    };
  }

  function sendRuntimeMessage(message, failureMessage) {
    chrome.runtime
      .sendMessage(message)
      .then((response) => {
        if (!response?.ok) {
          throw new Error(response?.error ?? failureMessage);
        }
      })
      .catch((error) => {
        console.error(failureMessage, error);
      });
  }

  function recordCleanup({
    parameterCount,
    linksCleaned = 0,
    addressesCleaned = 0
  }) {
    pageRemovedCount += parameterCount;
    sendRuntimeMessage(
      {
        type: "link-scrub:record-cleanup",
        parameterCount,
        linksCleaned,
        addressesCleaned,
        pageCount: pageRemovedCount
      },
      "Link Scrub could not record this local cleanup."
    );
  }

  function syncBadge() {
    sendRuntimeMessage(
      {
        type: "link-scrub:sync-badge",
        pageCount: pageRemovedCount
      },
      "Link Scrub could not synchronize its badge."
    );
  }

  async function processCurrentAddress({
    automatic,
    newNavigation = false
  }) {
    const rawUrl = window.location.href;
    const result = createAddressAnalysis(rawUrl);
    const excluded = result.reason === "excluded-hostname";
    currentPageExcluded = excluded;
    const shouldClean =
      result.changed &&
      state.enabled &&
      !excluded &&
      (automatic ? state.cleanAddressBar : true);

    if (
      newNavigation ||
      !addressReport ||
      result.changed ||
      addressReport.cleanUrl !== rawUrl
    ) {
      setAddressReport(rawUrl, result);
    }

    if (!shouldClean) {
      lastObservedUrl = rawUrl;
      return {
        ok: true,
        changed: false,
        result
      };
    }

    try {
      history.replaceState(history.state, "", result.url);
    } catch (error) {
      console.error(
        "Link Scrub could not replace this page address without reloading.",
        error
      );
      return {
        ok: false,
        changed: false,
        error: "This page did not allow its address to be cleaned."
      };
    }

    lastObservedUrl = window.location.href;
    setAddressReport(rawUrl, result);
    recordCleanup({
      parameterCount: result.removedCount,
      addressesCleaned: 1
    });

    return {
      ok: true,
      changed: true,
      result
    };
  }

  function enqueueAddressProcessing(options) {
    const operation = addressQueue.then(() => processCurrentAddress(options));
    addressQueue = operation.catch((error) => {
      console.error("Link Scrub could not process the current address.", error);
    });
    return operation;
  }

  function shouldCleanPageLinks() {
    return Boolean(
      state?.enabled && state.cleanPageLinks && !isCurrentPageExcluded()
    );
  }

  function cleanAnchor(anchor) {
    if (!anchor.isConnected || !shouldCleanPageLinks()) {
      return null;
    }

    const rawHref = anchor.getAttribute("href");
    if (!rawHref) {
      return null;
    }

    const result = cleanUrl(rawHref, {
      parameterMatcher: trackingParameterMatcher,
      isHostnameExcluded: hostnameExclusionMatcher,
      baseUrl: document.baseURI
    });
    if (!result.changed) {
      return null;
    }

    anchor.setAttribute("href", result.url);
    return result;
  }

  function flushAnchors() {
    flushScheduled = false;
    if (!shouldCleanPageLinks()) {
      pendingAnchors.clear();
      return;
    }

    let linksCleaned = 0;
    let parameterCount = 0;
    const anchors = [];
    for (const anchor of pendingAnchors) {
      pendingAnchors.delete(anchor);
      anchors.push(anchor);
      if (anchors.length === ANCHOR_BATCH_SIZE) {
        break;
      }
    }

    for (const anchor of anchors) {
      const result = cleanAnchor(anchor);
      if (result) {
        linksCleaned += 1;
        parameterCount += result.removedCount;
      }
    }

    if (parameterCount > 0) {
      recordCleanup({ parameterCount, linksCleaned });
    }
    if (pendingAnchors.size > 0) {
      scheduleFlush(true);
    }
  }

  function scheduleFlush(deferred = false) {
    if (flushScheduled) {
      return;
    }
    flushScheduled = true;
    if (deferred) {
      setTimeout(flushAnchors, 0);
    } else {
      queueMicrotask(flushAnchors);
    }
  }

  function queueAnchorsFrom(node) {
    if (!shouldCleanPageLinks()) {
      return;
    }

    if (node instanceof HTMLAnchorElement && node.hasAttribute("href")) {
      pendingAnchors.add(node);
    }
    if (node.querySelectorAll) {
      for (const anchor of node.querySelectorAll("a[href]")) {
        pendingAnchors.add(anchor);
      }
    }

    if (pendingAnchors.size > 0) {
      scheduleFlush();
    }
  }

  function buildPopupStatus() {
    const currentUrl = window.location.href;
    const liveResult = createAddressAnalysis(currentUrl);
    const excluded = liveResult.reason === "excluded-hostname";
    const reportMatchesCurrent =
      addressReport &&
      (addressReport.originalUrl === currentUrl ||
        addressReport.cleanUrl === currentUrl);
    const report = reportMatchesCurrent
      ? addressReport
      : {
          originalUrl: currentUrl,
          cleanUrl: liveResult.url,
          removedParameters: liveResult.removedParameters,
          removedCount: liveResult.removedCount,
          eligible: liveResult.eligible,
          reason: liveResult.reason
        };

    return {
      originalUrl: excluded ? currentUrl : report.originalUrl,
      currentUrl,
      cleanUrl: excluded ? currentUrl : report.cleanUrl,
      removedParameters: excluded ? [] : [...report.removedParameters],
      removedCount: excluded ? 0 : report.removedCount,
      eligible: liveResult.eligible,
      excluded,
      enabled: state.enabled,
      canClean: state.enabled && !excluded && liveResult.changed
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      return false;
    }

    if (!state) {
      sendResponse({ ok: false, error: "Link Scrub is still loading." });
      return false;
    }

    if (message?.type === "link-scrub:get-status") {
      sendResponse({ ok: true, status: buildPopupStatus() });
      return false;
    }

    if (message?.type !== "link-scrub:clean-now") {
      return false;
    }

    if (!state.enabled) {
      sendResponse({ ok: false, error: "Turn Link Scrub on first." });
      return false;
    }
    if (isCurrentPageExcluded()) {
      sendResponse({
        ok: false,
        error: "This hostname is excluded in Link Scrub settings."
      });
      return false;
    }

    enqueueAddressProcessing({ automatic: false })
      .then((outcome) => {
        if (!outcome.ok) {
          sendResponse({ ok: false, error: outcome.error });
          return;
        }
        sendResponse({
          ok: true,
          changed: outcome.changed,
          status: buildPopupStatus()
        });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STATE_KEY]?.newValue) {
      return;
    }

    const nextState = sanitizeState(changes[STATE_KEY].newValue);
    const nextFingerprint = getSettingsFingerprint(nextState);
    state = nextState;

    if (nextFingerprint !== settingsFingerprint) {
      settingsFingerprint = nextFingerprint;
      compileSettings();
      queueAnchorsFrom(document);
      enqueueAddressProcessing({ automatic: true }).catch((error) => {
        console.error(
          "Link Scrub could not apply updated address settings.",
          error
        );
      });
      syncBadge();
    }
  });

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        queueAnchorsFrom(record.target);
        continue;
      }
      for (const node of record.addedNodes) {
        queueAnchorsFrom(node);
      }
    }
  });
  observer.observe(document, {
    attributes: true,
    attributeFilter: ["href"],
    childList: true,
    subtree: true
  });

  function checkForNavigation() {
    if (!state || window.location.href === lastObservedUrl) {
      return;
    }
    enqueueAddressProcessing({
      automatic: true,
      newNavigation: true
    }).catch((error) => {
      console.error("Link Scrub could not process a page navigation.", error);
    });
  }

  window.addEventListener("popstate", checkForNavigation);
  window.addEventListener("hashchange", checkForNavigation);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      checkForNavigation();
    }
  });
  setInterval(checkForNavigation, 750);

  const stored = await chrome.storage.local.get(STATE_KEY);
  state = sanitizeState(stored[STATE_KEY]);
  settingsFingerprint = getSettingsFingerprint(state);
  compileSettings();

  await enqueueAddressProcessing({
    automatic: true,
    newNavigation: true
  });
  queueAnchorsFrom(document);
  syncBadge();
})().catch((error) => {
  console.error("Link Scrub could not initialize on this page.", error);
});
