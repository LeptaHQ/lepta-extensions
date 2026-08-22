import {
  createDefaultState,
  createHighlightEntry,
  deleteEntry,
  getPageIdentity,
  mergeImportedState,
  upsertEntry
} from "./lib/core.js";
import {
  extensionApi,
  getStorageUsage,
  loadState,
  updateState
} from "./lib/storage.js";

const CONTEXT_MENU_ID = "page-notes-save-selection";
const RESOLUTION_STATUSES = new Set(["resolved", "unresolved"]);
let menuQueue = Promise.resolve();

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
  if (sourceIdentity.pageKey !== payloadIdentity.pageKey) {
    throw new Error("The page changed before the highlight could be saved.");
  }

  const entry = createHighlightEntry({
    ...message,
    url: sourceIdentity.url,
    title: sourceIdentity.title
  });
  if (!entry) {
    throw new Error("The selected text could not be saved.");
  }
  return mutateEntry(entry);
}

async function updateHighlightResolutions(message) {
  const updates = Array.isArray(message.updates)
    ? message.updates.slice(0, 100)
    : [];
  if (!updates.length) {
    return 0;
  }

  const byId = new Map(
    updates
      .filter(
        (update) =>
          typeof update?.id === "string" &&
          RESOLUTION_STATUSES.has(update?.status)
      )
      .map((update) => [update.id, update])
  );
  let changedCount = 0;

  await updateState((current) => {
    const now = Date.now();
    for (const entry of current.entries) {
      const update = byId.get(entry.id);
      if (
        !update ||
        entry.kind !== "highlight" ||
        entry.pageKey !== message.pageKey
      ) {
        continue;
      }

      const reason =
        update.status === "unresolved"
          ? String(update.reason || "not-found").slice(0, 80)
          : "";
      if (
        entry.resolution.status === update.status &&
        entry.resolution.reason === reason
      ) {
        continue;
      }

      entry.resolution = {
        status: update.status,
        reason,
        checkedAt: now,
        resolvedAt:
          update.status === "resolved"
            ? entry.resolution.resolvedAt ?? now
            : null
      };
      changedCount += 1;
    }

    if (changedCount) {
      current.updatedAt = now;
    }
    return current;
  });

  return changedCount;
}

async function handleCommand(message, sender) {
  const command = message.type.slice("page-notes:".length);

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
  if (command === "update-highlight-resolutions") {
    return { changedCount: await updateHighlightResolutions(message) };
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
  void extensionApi.tabs
    .sendMessage(
      tab.id,
      {
        type: "page-notes:capture-selection",
        expectedText: info.selectionText ?? ""
      },
      { frameId }
    )
    .then((response) => {
      if (!response?.ok) {
        throw new Error(response?.error || "The selection could not be saved.");
      }
    })
    .catch((error) => {
      console.error("Page Notes could not capture the selection.", error);
    });
});

extensionApi.runtime.onInstalled.addListener(() => {
  void queueContextMenuInstall().catch((error) => {
    console.error("Page Notes could not install its context menu.", error);
  });
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueContextMenuInstall().catch((error) => {
    console.error("Page Notes could not refresh its context menu.", error);
  });
});

void queueContextMenuInstall().catch((error) => {
  console.error("Page Notes could not initialize its context menu.", error);
});
