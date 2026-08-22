import {
  STATE_KEY,
  buildContextFingerprint,
  formatBadgeText,
  getBadgeCount,
  getSafeUrl
} from "./lib/core.js";
import {
  bulkUpdateStoredItems,
  clearPendingError,
  clearStoredItems,
  createStoredItem,
  deleteStoredItems,
  extensionApi,
  getStorageInfo,
  importStoredData,
  initializeStore,
  loadState,
  recordPendingError,
  runRetention,
  updateStoredItem,
  updateStoredSettings
} from "./lib/store.js";
import {
  ensureRetentionAlarm,
  handleRetentionAlarm
} from "./lib/runtime.js";

const MENU_IDS = Object.freeze({
  selection: "quick-capture-selection",
  link: "quick-capture-link",
  page: "quick-capture-page",
  inbox: "quick-capture-inbox"
});
let badgeQueue = Promise.resolve();

function getErrorMessage(error) {
  return error instanceof Error
    ? error.message
    : String(error || "Quick Capture encountered an unknown error.");
}

async function exposeError(error, source) {
  console.error(`Quick Capture ${source} error.`, error);
  try {
    await recordPendingError(error, source);
  } catch (storageError) {
    console.error("Quick Capture could not persist its error state.", storageError);
  }

  await Promise.allSettled([
    extensionApi.action.setBadgeBackgroundColor({ color: "#ef4444" }),
    extensionApi.action.setBadgeText({ text: "!" }),
    extensionApi.action.setTitle({
      title: `Quick Capture error: ${getErrorMessage(error)}`
    })
  ]);
}

async function applyBadge() {
  const currentState = await loadState({ repair: false });
  if (currentState.pendingError) {
    await Promise.all([
      extensionApi.action.setBadgeBackgroundColor({ color: "#ef4444" }),
      extensionApi.action.setBadgeText({ text: "!" }),
      extensionApi.action.setTitle({
        title: `Quick Capture error: ${currentState.pendingError.message}`
      })
    ]);
    return;
  }

  const count = getBadgeCount(currentState);
  await Promise.all([
    extensionApi.action.setBadgeBackgroundColor({ color: "#0f9f8f" }),
    extensionApi.action.setBadgeText({ text: formatBadgeText(count) }),
    extensionApi.action.setTitle({
      title:
        count === null
          ? "Quick Capture"
          : `Quick Capture — ${count} ${
              currentState.settings.badgeMode === "inbox"
                ? "total"
                : "unarchived"
            }`
    })
  ]);
}

function syncBadge() {
  const result = badgeQueue.then(applyBadge, applyBadge);
  badgeQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function removeAllContextMenus() {
  return new Promise((resolve, reject) => {
    extensionApi.contextMenus.removeAll(() => {
      const lastError = extensionApi.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
      } else {
        resolve();
      }
    });
  });
}

function createContextMenu(options) {
  return new Promise((resolve, reject) => {
    extensionApi.contextMenus.create(options, () => {
      const lastError = extensionApi.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
      } else {
        resolve();
      }
    });
  });
}

async function setupContextMenus() {
  await removeAllContextMenus();
  await Promise.all([
    createContextMenu({
      id: MENU_IDS.selection,
      title: "Capture selection",
      contexts: ["selection"]
    }),
    createContextMenu({
      id: MENU_IDS.link,
      title: "Capture link",
      contexts: ["link"]
    }),
    createContextMenu({
      id: MENU_IDS.page,
      title: "Capture page",
      contexts: ["page", "frame"]
    }),
    createContextMenu({
      id: MENU_IDS.inbox,
      title: "Open Quick Capture inbox",
      contexts: ["all"]
    })
  ]);
}

async function openInbox() {
  await extensionApi.runtime.openOptionsPage();
}

function getPageUrl(info, tab) {
  return (
    getSafeUrl(info.frameUrl) ||
    getSafeUrl(info.pageUrl) ||
    getSafeUrl(tab?.url)
  );
}

function createContextInput(info, tab) {
  const pageUrl = getPageUrl(info, tab);
  const pageTitle = String(tab?.title || "").trim();
  const baseContext = {
    pageTitle,
    pageUrl,
    before: "",
    after: ""
  };

  if (info.menuItemId === MENU_IDS.selection) {
    return {
      type: "selection",
      text: info.selectionText || "",
      title: pageTitle,
      url: pageUrl,
      selectionContext: baseContext
    };
  }

  if (info.menuItemId === MENU_IDS.link) {
    const linkUrl = getSafeUrl(info.linkUrl);
    return {
      type: "link",
      text: linkUrl,
      title: pageTitle,
      url: linkUrl,
      selectionContext: baseContext
    };
  }

  return {
    type: "page",
    text: pageTitle || pageUrl,
    title: pageTitle,
    url: pageUrl,
    selectionContext: null
  };
}

async function captureFromContext(info, tab) {
  if (info.menuItemId === MENU_IDS.inbox) {
    await openInbox();
    return;
  }

  const input = createContextInput(info, tab);
  const fingerprint = await buildContextFingerprint(input);
  await createStoredItem(input, {
    contextFingerprint: fingerprint
  });
  await syncBadge();
}

async function captureActivePage() {
  const [tab] = await extensionApi.tabs.query({
    active: true,
    currentWindow: true
  });
  const url = getSafeUrl(tab?.url);
  if (!url) {
    throw new Error("This browser page cannot be captured.");
  }

  const title = String(tab.title || "").trim();
  const { result } = await createStoredItem({
    type: "page",
    text: title || url,
    title,
    url
  });
  await syncBadge();
  return result;
}

async function withStorageInfo(state, result = {}) {
  return {
    state,
    result,
    storageInfo: await getStorageInfo(state)
  };
}

async function handleMessage(message) {
  switch (message?.type) {
    case "GET_STATE": {
      const state = await loadState({ repair: false });
      return withStorageInfo(state);
    }
    case "CREATE_ITEM": {
      const mutation = await createStoredItem(message.item);
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "UPDATE_ITEM": {
      const mutation = await updateStoredItem(message.itemId, message.changes);
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "BULK_UPDATE": {
      const mutation = await bulkUpdateStoredItems(
        message.itemIds,
        message.action
      );
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "DELETE_ITEMS": {
      const mutation = await deleteStoredItems(message.itemIds);
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "CLEAR_ITEMS": {
      const mutation = await clearStoredItems(message.scope);
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "UPDATE_SETTINGS": {
      const mutation = await updateStoredSettings(message.settings);
      await ensureRetentionAlarm(extensionApi.alarms, { rebuild: true });
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "IMPORT_DATA": {
      const mutation = await importStoredData(message.data, message.mode);
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "CLEAR_ERROR": {
      const mutation = await clearPendingError();
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "RUN_RETENTION": {
      const mutation = await runRetention();
      return withStorageInfo(mutation.state, mutation.result);
    }
    case "OPEN_INBOX": {
      await openInbox();
      return { opened: true };
    }
    default:
      throw new Error("Quick Capture received an unsupported request.");
  }
}

async function initializeBackground({
  rebuildMenus = false,
  rebuildRetentionAlarm = false,
  runRetentionNow = false
} = {}) {
  await initializeStore();
  if (runRetentionNow) {
    await runRetention();
  }
  await ensureRetentionAlarm(extensionApi.alarms, {
    rebuild: rebuildRetentionAlarm
  });
  if (rebuildMenus) {
    await setupContextMenus();
  }
  await syncBadge();
}

extensionApi.runtime.onInstalled.addListener((details) => {
  void initializeBackground({
    rebuildMenus: true,
    rebuildRetentionAlarm: true,
    runRetentionNow: true
  })
    .then(() => {
      if (details.reason === "install") {
        return openInbox();
      }
      return undefined;
    })
    .catch((error) => exposeError(error, "installation"));
});

extensionApi.runtime.onStartup.addListener(() => {
  void initializeBackground({ runRetentionNow: true }).catch((error) =>
    exposeError(error, "startup")
  );
});

extensionApi.contextMenus.onClicked.addListener((info, tab) => {
  void captureFromContext(info, tab).catch((error) =>
    exposeError(error, "context capture")
  );
});

extensionApi.alarms.onAlarm.addListener((alarm) => {
  void handleRetentionAlarm(alarm, { runRetention, syncBadge })
    .catch((error) => exposeError(error, "retention"));
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]) {
    void syncBadge().catch((error) =>
      exposeError(error, "badge")
    );
  }
});

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id && sender.id !== extensionApi.runtime.id) {
    return false;
  }

  void handleMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch(async (error) => {
      await exposeError(error, `request:${message?.type || "unknown"}`);
      sendResponse({ ok: false, error: getErrorMessage(error) });
    });
  return true;
});

extensionApi.commands.onCommand.addListener((command) => {
  if (command === "open-inbox") {
    void openInbox().catch((error) => exposeError(error, "command"));
  } else if (command === "capture-page") {
    void captureActivePage().catch((error) =>
      exposeError(error, "page command")
    );
  }
});

extensionApi.omnibox.setDefaultSuggestion({
  description:
    "Save <match>%s</match> as a note, or type <match>inbox</match> to open Quick Capture"
});

extensionApi.omnibox.onInputChanged.addListener((text, suggest) => {
  const query = text.trim().toLocaleLowerCase();
  if ("inbox".startsWith(query) || "open".startsWith(query)) {
    suggest([
      {
        content: "inbox",
        description: "Open the Quick Capture inbox"
      }
    ]);
  }
});

extensionApi.omnibox.onInputEntered.addListener((text) => {
  const value = text.trim();
  if (["inbox", "open", "list"].includes(value.toLocaleLowerCase())) {
    void openInbox().catch((error) => exposeError(error, "omnibox"));
    return;
  }
  if (!value) {
    return;
  }

  void createStoredItem({ type: "note", text: value })
    .then(() => syncBadge())
    .catch((error) => exposeError(error, "omnibox capture"));
});

void initializeBackground().catch((error) =>
  exposeError(error, "initialization")
);
