import {
  createDefaultState,
  createHighlightEntry,
  createNavigationResolutionTombstones,
  deleteEntry,
  getPageIdentity,
  mergeImportedState,
  replaceDocumentResolutionReport,
  sanitizeDocumentResolutionReports,
  summarizeDocumentResolutions,
  upsertEntry
} from "./lib/core.js";
import {
  extensionApi,
  getStorageUsage,
  loadState,
  updateState
} from "./lib/storage.js";

const CONTEXT_MENU_ID = "page-notes-save-selection";
const RESOLUTION_SESSION_KEY = "pageNotesDocumentResolutionsV1";
const UPGRADE_WARNING =
  "Refresh this page to finish the Page Notes privacy update.";
let menuQueue = Promise.resolve();
let documentResolutionReports = [];
const stateInitialization = loadState();
void stateInitialization.catch((error) => {
  console.error("Page Notes could not initialize its stored state.", error);
});
const resolutionInitialization = hydrateDocumentResolutionReports();
void resolutionInitialization.catch((error) => {
  console.error("Page Notes could not restore document resolution reports.", error);
});
let resolutionQueue = Promise.resolve();

async function hydrateDocumentResolutionReports() {
  const stored = await extensionApi.storage.session.get(RESOLUTION_SESSION_KEY);
  const rawReports = stored[RESOLUTION_SESSION_KEY];
  documentResolutionReports = sanitizeDocumentResolutionReports(
    rawReports
  );
  if (
    JSON.stringify(rawReports ?? []) !==
    JSON.stringify(documentResolutionReports)
  ) {
    await extensionApi.storage.session.set({
      [RESOLUTION_SESSION_KEY]: documentResolutionReports
    });
  }
}

function updateDocumentResolutionReports(mutator) {
  const previousOperation = resolutionQueue;
  const operation = Promise.all([
    resolutionInitialization,
    previousOperation
  ]).then(async () => {
    const nextReports = sanitizeDocumentResolutionReports(
      mutator(documentResolutionReports)
    );
    if (
      JSON.stringify(nextReports) !== JSON.stringify(documentResolutionReports)
    ) {
      await extensionApi.storage.session.set({
        [RESOLUTION_SESSION_KEY]: nextReports
      });
      documentResolutionReports = nextReports;
    }
    return documentResolutionReports;
  });
  resolutionQueue = operation.then(
    () => undefined,
    () => undefined
  );
  void operation.catch((error) => {
    console.error("Page Notes could not update document resolution reports.", error);
  });
  return operation;
}

async function installContextMenu() {
  await new Promise((resolve, reject) => {
    extensionApi.contextMenus.removeAll(() => {
      const error = extensionApi.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve();
      }
    });
  });
  await new Promise((resolve, reject) => {
    extensionApi.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: "Save selection to Page Notes",
        contexts: ["selection"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      },
      () => {
        const error = extensionApi.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
        } else {
          resolve();
        }
      }
    );
  });
}

function queueContextMenuInstall() {
  const operation = menuQueue.then(installContextMenu);
  menuQueue = operation.catch(() => undefined);
  return operation;
}

async function mutateEntry(rawEntry) {
  let savedEntry;
  await updateState((current) => {
    const result = upsertEntry(current, rawEntry);
    savedEntry = result.entry;
    return result.state;
  });
  return savedEntry;
}

async function createHighlight(message, sender) {
  const senderUrl = sender.url || sender.tab?.url;
  if (!senderUrl) {
    throw new Error("Page Notes could not identify the source tab.");
  }

  const sourceIdentity = getPageIdentity(
    senderUrl,
    message.title || sender.tab?.title
  );
  const payloadIdentity = getPageIdentity(message.url, message.title);
  if (
    new URL(sourceIdentity.url).origin !==
    new URL(payloadIdentity.url).origin
  ) {
    throw new Error("The page changed before the highlight could be saved.");
  }

  const entry = createHighlightEntry({
    ...message,
    url: payloadIdentity.url,
    title: payloadIdentity.title
  });
  if (!entry) {
    throw new Error("The selected text could not be saved.");
  }
  return mutateEntry(entry);
}

async function recordDocumentResolutions(message, sender) {
  if (!Number.isInteger(sender.tab?.id) || !sender.url) {
    throw new Error("Page Notes could not identify the reporting document.");
  }
  const frameId = Number.isInteger(sender.frameId) ? sender.frameId : 0;
  let currentTab;
  try {
    currentTab = await extensionApi.tabs.get(sender.tab.id);
  } catch {
    throw new Error("The reporting tab is no longer open.");
  }

  const senderIdentity = getPageIdentity(sender.url);
  const reportIdentity = getPageIdentity(message.pageKey);
  if (
    new URL(senderIdentity.url).origin !==
    new URL(reportIdentity.url).origin
  ) {
    throw new Error("The reporting document changed before it was checked.");
  }
  if (frameId === 0) {
    let tabIdentity;
    try {
      tabIdentity = getPageIdentity(currentTab.url);
    } catch {
      throw new Error("The reporting tab is no longer on a supported page.");
    }
    if (tabIdentity.pageKey !== reportIdentity.pageKey) {
      throw new Error("The reporting tab navigated before it was checked.");
    }
  }

  await updateDocumentResolutionReports((reports) => {
    const now = Date.now();
    const checkedAt = Number.isFinite(message.checkedAt)
      ? Math.min(now, Math.max(1, Math.floor(message.checkedAt)))
      : now;
    return replaceDocumentResolutionReport(reports, {
      tabId: sender.tab.id,
      frameId,
      documentToken: message.documentToken,
      pageKey: reportIdentity.pageKey,
      resolutions: message.resolutions,
      checkedAt
    });
  });
  try {
    await extensionApi.tabs.get(sender.tab.id);
  } catch {
    await updateDocumentResolutionReports((reports) =>
      reports.filter((report) => report.tabId !== sender.tab.id)
    );
    throw new Error("The reporting tab closed before its status was recorded.");
  }

  return message.resolutions?.length ?? 0;
}

function createNavigationTombstones(
  reports,
  tabId,
  rawUrl,
  allFrames,
  now = Date.now()
) {
  const existingReports = reports.filter(
    (report) =>
      report.tabId === tabId && (allFrames || report.frameId === 0)
  );
  let pageKey;
  try {
    pageKey = getPageIdentity(rawUrl).pageKey;
  } catch {
    if (!existingReports.length) {
      return reports;
    }
    pageKey =
      existingReports.find((report) => report.frameId === 0)?.pageKey ??
      existingReports[0].pageKey;
  }
  return createNavigationResolutionTombstones(
    reports,
    { tabId, pageKey, allFrames, checkedAt: now },
    now
  );
}

function isMissingReceiverError(error) {
  return /receiving end does not exist|could not establish connection|message port closed/i.test(
    error?.message ?? ""
  );
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isCaptureResponse(value) {
  return (
    value?.contentVersion === 4 &&
    (value.ok === true || value.ok === false)
  );
}

function clearLegacyPageNotesArtifacts() {
  const legacyNames = new Set([
    "page-notes-amber",
    "page-notes-cobalt",
    "page-notes-rose",
    "page-notes-mint"
  ]);
  const cleanup = () => {
    for (const name of legacyNames) {
      globalThis.CSS?.highlights?.delete(name);
    }
    document.documentElement
      .querySelectorAll(
        ':scope > page-notes-overlay-root, :scope > page-notes-marker-root, :scope > page-notes-toast-root, :scope > div[data-page-notes-owned]:not([data-page-notes-surface])'
      )
      .forEach((element) => element.remove());
  };

  if (!globalThis.__pageNotesLegacyCleanupV1) {
    Object.defineProperty(globalThis, "__pageNotesLegacyCleanupV1", {
      value: true
    });
    const registry = globalThis.CSS?.highlights;
    if (registry) {
      try {
        const nativeSet = registry.set.bind(registry);
        Object.defineProperty(registry, "set", {
          configurable: true,
          value(name, highlight) {
            if (legacyNames.has(String(name))) {
              registry.delete(name);
              return registry;
            }
            return nativeSet(name, highlight);
          }
        });
      } catch {
        // Periodic cleanup still protects documents with a fixed registry API.
      }
    }
    new MutationObserver(cleanup).observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true
    });
    setInterval(cleanup, 16);
  }
  cleanup();
}

function clearStalePageNotesArtifacts() {
  for (const name of [
    "page-notes-amber",
    "page-notes-cobalt",
    "page-notes-rose",
    "page-notes-mint"
  ]) {
    globalThis.CSS?.highlights?.delete(name);
  }
  document.documentElement
    .querySelectorAll(
      ':scope > page-notes-overlay-root, :scope > page-notes-marker-root, :scope > page-notes-toast-root, :scope > div[data-page-notes-owned]:not([data-page-notes-surface]), :scope > div[data-page-notes-owned][data-page-notes-surface="overlay"], :scope > div[data-page-notes-owned][data-page-notes-surface="marker"], :scope > div[data-page-notes-owned][data-page-notes-surface="toast"]'
    )
    .forEach((element) => element.remove());
}

async function clearLegacyArtifactsInOpenTabs({ reloadTabs = false } = {}) {
  const tabs = await extensionApi.tabs.query({
    url: ["http://*/*", "https://*/*"]
  });
  await Promise.all(
    tabs.map(async (tab) => {
      if (!Number.isInteger(tab.id)) {
        return;
      }
      try {
        await extensionApi.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: clearLegacyPageNotesArtifacts
        });
      } catch (error) {
        console.warn(
          `Page Notes could not clear legacy highlights from tab ${tab.id}.`,
          error
        );
      }
      if (reloadTabs) {
        try {
          await extensionApi.tabs.reload(tab.id);
        } catch (error) {
          console.warn(
            `Page Notes could not reload legacy tab ${tab.id}.`,
            error
          );
        }
      }
    })
  );
}

async function waitForUpdatedContent(tabId, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const status = await getContentStatus(tabId, 0);
      if (status?.version === 4 && status.ready) {
        return true;
      }
    } catch {
      // Navigation can temporarily invalidate the target frame.
    }
    await delay(250);
  }
  return false;
}

async function retireLegacyContentScripts() {
  const tabs = await extensionApi.tabs.query({
    url: ["http://*/*", "https://*/*"]
  });
  await clearLegacyArtifactsInOpenTabs({ reloadTabs: true });

  await Promise.all(
    tabs.map(async (tab) => {
      if (!Number.isInteger(tab.id) || (await waitForUpdatedContent(tab.id))) {
        return;
      }
      try {
        await extensionApi.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: clearLegacyPageNotesArtifacts
        });
      } catch (error) {
        console.warn(
          `Page Notes could not maintain legacy protection in tab ${tab.id}.`,
          error
        );
      }
      await setCaptureBadge(
        tab.id,
        UPGRADE_WARNING
      ).catch((error) => {
        console.warn(
          `Page Notes could not show the update warning for tab ${tab.id}.`,
          error
        );
      });
      void clearUpgradeWarningIfReady(tab.id).catch((error) => {
        console.warn(
          `Page Notes could not recheck upgraded tab ${tab.id}.`,
          error
        );
      });
    })
  );
}

async function getContentStatus(tabId, frameId) {
  try {
    return await extensionApi.tabs.sendMessage(
      tabId,
      { type: "page-notes:get-content-status" },
      { frameId }
    );
  } catch (error) {
    if (isMissingReceiverError(error)) {
      return null;
    }
    throw error;
  }
}

async function waitForContentReady(tabId, frameId) {
  for (const wait of [0, 40, 120, 300, 600]) {
    if (wait) {
      await delay(wait);
    }
    const status = await getContentStatus(tabId, frameId);
    if (!status) {
      return null;
    }
    if (status.error) {
      throw new Error(status.error);
    }
    if (status.ready) {
      return status;
    }
  }
  throw new Error("Page Notes did not finish attaching to this page.");
}

async function sendCaptureMessage(tabId, frameId, expectedText) {
  const message = {
    type: "page-notes:capture-selection-v4",
    expectedText: expectedText ?? ""
  };
  const options = { frameId };

  try {
    const response = await extensionApi.tabs.sendMessage(tabId, message, options);
    if (isCaptureResponse(response)) {
      return { ...response, injected: false };
    }
  } catch (error) {
    if (!isMissingReceiverError(error)) {
      throw error;
    }
  }

  const existingStatus = await waitForContentReady(tabId, frameId);
  if (existingStatus) {
    const response = await extensionApi.tabs.sendMessage(tabId, message, options);
    if (!isCaptureResponse(response)) {
      throw new Error("Page Notes did not answer the highlight request.");
    }
    return { ...response, injected: false };
  }

  await extensionApi.scripting.executeScript({
    target: {
      tabId,
      frameIds: [frameId]
    },
    func: clearStalePageNotesArtifacts
  });
  await extensionApi.scripting.executeScript({
    target: {
      tabId,
      frameIds: [frameId]
    },
    files: ["content.js"]
  });

  const injectedStatus = await waitForContentReady(tabId, frameId);
  if (!injectedStatus) {
    throw new Error("Page Notes could not attach to this page.");
  }
  const response = await extensionApi.tabs.sendMessage(tabId, message, options);
  if (!isCaptureResponse(response)) {
    throw new Error("Page Notes did not answer the highlight request.");
  }
  return { ...response, injected: true };
}

async function setCaptureBadge(tabId, errorMessage = "") {
  const failed = Boolean(errorMessage);
  await Promise.all([
    extensionApi.action.setBadgeBackgroundColor({
      tabId,
      color: failed ? "#a43d4e" : "#153c8c"
    }),
    extensionApi.action.setBadgeText({
      tabId,
      text: failed ? "!" : ""
    }),
    extensionApi.action.setTitle({
      tabId,
      title: failed
        ? `Page Notes: ${errorMessage} Open the popup for details.`
        : "Page Notes"
    })
  ]);
}

async function hasUpgradeWarning(tabId) {
  const title = await extensionApi.action.getTitle({ tabId });
  return title.includes(UPGRADE_WARNING);
}

async function clearUpgradeWarning(tabId) {
  if (await hasUpgradeWarning(tabId)) {
    await setCaptureBadge(tabId);
    return true;
  }
  return false;
}

async function clearUpgradeWarningIfReady(tabId) {
  if (
    !(await hasUpgradeWarning(tabId)) ||
    !(await waitForUpdatedContent(tabId, 1_500))
  ) {
    return false;
  }
  await setCaptureBadge(tabId);
  return true;
}

async function updateCaptureBadge(tabId, frameId, errorMessage = "") {
  if (frameId !== 0 && (await hasUpgradeWarning(tabId))) {
    return;
  }
  await setCaptureBadge(tabId, errorMessage);
}

async function captureSelectionInFrame(tabId, frameId, expectedText) {
  try {
    const response = await sendCaptureMessage(
      tabId,
      frameId,
      expectedText
    );
    if (!response?.ok) {
      throw new Error(response?.error || "The selection could not be saved.");
    }
    await updateCaptureBadge(tabId, frameId);
    return response;
  } catch (error) {
    await updateCaptureBadge(tabId, frameId, error.message).catch((badgeError) => {
      console.error("Page Notes could not show its failure badge.", badgeError);
    });
    throw error;
  }
}

async function handleCommand(message, sender) {
  await stateInitialization;
  const command = message.type.slice("page-notes:".length);

  if (command === "content-ready") {
    if (
      Number.isInteger(sender.tab?.id) &&
      (Number.isInteger(sender.frameId) ? sender.frameId : 0) === 0
    ) {
      await clearUpgradeWarning(sender.tab.id);
    }
    return {};
  }
  if (command === "get-state") {
    return { state: await loadState() };
  }
  if (command === "get-usage") {
    return { bytes: await getStorageUsage() };
  }
  if (command === "upsert-entry") {
    return { entry: await mutateEntry(message.entry) };
  }
  if (command === "delete-entry") {
    await updateState((current) => deleteEntry(current, message.entryId));
    return {};
  }
  if (command === "create-highlight") {
    return { entry: await createHighlight(message, sender) };
  }
  if (command === "report-document-resolutions") {
    return {
      observedCount: await recordDocumentResolutions(message, sender)
    };
  }
  if (command === "get-resolution-snapshot") {
    await resolutionInitialization;
    await resolutionQueue;
    return {
      resolutions: summarizeDocumentResolutions(documentResolutionReports)
    };
  }
  if (command === "capture-selection-in-tab") {
    if (!Number.isInteger(message.tabId) || message.tabId < 0) {
      throw new Error("Page Notes could not identify the tab to highlight.");
    }
    return captureSelectionInFrame(
      message.tabId,
      Number.isInteger(message.frameId) ? message.frameId : 0,
      message.expectedText
    );
  }
  if (command === "update-settings") {
    await updateState((current) => {
      current.settings.showMarker = message.showMarker !== false;
      current.updatedAt = Date.now();
      return current;
    });
    return {};
  }
  if (command === "import-state") {
    let result;
    await updateState((current) => {
      result = mergeImportedState(current, message.data);
      return result.state;
    });
    return {
      importedCount: result.importedCount,
      totalCount: result.totalCount
    };
  }
  if (command === "clear-all") {
    await updateDocumentResolutionReports(() => []);
    await updateState((current) => ({
      ...createDefaultState(),
      settings: current.settings
    }));
    return {};
  }
  if (command === "open-notebook") {
    await extensionApi.runtime.openOptionsPage();
    return {};
  }

  throw new Error("Page Notes received an unknown command.");
}

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    sender.id !== extensionApi.runtime.id ||
    typeof message?.type !== "string" ||
    !message.type.startsWith("page-notes:")
  ) {
    return false;
  }

  void handleCommand(message, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => {
      console.error("Page Notes command failed.", error);
      sendResponse({ ok: false, error: error.message });
    });
  return true;
});

extensionApi.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) {
    return;
  }

  const frameId = Number.isInteger(info.frameId) ? info.frameId : 0;
  void captureSelectionInFrame(tab.id, frameId, info.selectionText ?? "")
    .catch((error) => {
      console.error("Page Notes could not capture the selection.", error);
    });
});

extensionApi.runtime.onInstalled.addListener((details) => {
  void queueContextMenuInstall().catch((error) => {
    console.error("Page Notes could not install its context menu.", error);
  });
  if (details.reason === "update" && details.previousVersion === "1.0.0") {
    void retireLegacyContentScripts().catch((error) => {
      console.error("Page Notes could not retire legacy page highlights.", error);
    });
  }
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueContextMenuInstall().catch((error) => {
    console.error("Page Notes could not refresh its context menu.", error);
  });
});

void queueContextMenuInstall().catch((error) => {
  console.error("Page Notes could not initialize its context menu.", error);
});

extensionApi.tabs.onRemoved.addListener((tabId) => {
  void updateDocumentResolutionReports((reports) =>
    reports.filter((report) => report.tabId !== tabId)
  );
});

extensionApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete") {
    void clearUpgradeWarningIfReady(tabId).catch((error) => {
      console.warn(
        `Page Notes could not verify the upgraded content in tab ${tabId}.`,
        error
      );
    });
  }
  if (!changeInfo.url && changeInfo.status !== "loading") {
    return;
  }
  void updateDocumentResolutionReports((reports) =>
    createNavigationTombstones(
      reports,
      tabId,
      tab.url,
      changeInfo.status === "loading"
    )
  );
});
