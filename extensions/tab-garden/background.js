import {
  MAX_SNOOZES,
  STATE_KEY,
  addHistory,
  addSession,
  addSnooze,
  bumpStatistics,
  calculateSnoozeTime,
  createDefaultStatistics,
  createSession,
  createSnooze,
  dedupeTabsForRestore,
  getDomainGroup,
  getEffectiveTabUrl,
  getNextSnoozeDueAt,
  getUnsupportedUrlReason,
  isRestorableUrl,
  normalizeComparableUrl,
  normalizeSessionName,
  sanitizeState,
  toStoredTab
} from "./lib/core.js";
import { extensionApi, loadState, saveState } from "./lib/store.js";

const NEXT_SNOOZE_ALARM = "tab-garden-next-snooze";
const SNOOZE_RECOVERY_ALARM = "tab-garden-snooze-recovery";
const RETRY_BASE_MINUTES = 5;
const GROUP_COLORS = ["purple", "green", "blue", "cyan", "yellow", "pink"];
const VALID_RESTORE_TARGETS = new Set(["current", "new"]);
let operationQueue = Promise.resolve();

function safeErrorMessage(error, fallback = "The browser could not complete that action.") {
  const message =
    error instanceof Error && error.message ? error.message : String(error ?? fallback);
  return message
    .replace(/\b(?:https?|file):\/\/\S+/gi, "this tab")
    .trim()
    .slice(0, 180) || fallback;
}

function queueOperation(operation) {
  const next = operationQueue.then(operation, operation);
  operationQueue = next.catch(() => {});
  return next;
}

function isFileUrl(rawUrl) {
  try {
    return new URL(rawUrl).protocol === "file:";
  } catch {
    return false;
  }
}

async function isFileAccessAllowed() {
  if (!extensionApi.extension?.isAllowedFileSchemeAccess) {
    return false;
  }

  try {
    return await extensionApi.extension.isAllowedFileSchemeAccess();
  } catch (error) {
    console.warn("Tab Garden could not read file-access permission.", error);
    return false;
  }
}

function fileAccessError() {
  return "Enable “Allow access to file URLs” for Tab Garden in chrome://extensions, then try again.";
}

function addResultWarning(result, warningMessage) {
  return {
    ...result,
    warnings: (result.warnings ?? 0) + 1,
    warningMessage
  };
}

async function resolveWindowId(requestedWindowId) {
  if (Number.isInteger(requestedWindowId)) {
    return requestedWindowId;
  }

  const window = await extensionApi.windows.getLastFocused();
  if (!Number.isInteger(window?.id)) {
    throw new Error("Tab Garden could not find the current browser window.");
  }
  return window.id;
}

async function getGroupLabels(tabs) {
  const groupIds = [
    ...new Set(
      tabs
        .map((tab) => tab.groupId)
        .filter((groupId) => Number.isInteger(groupId) && groupId >= 0)
    )
  ];
  const labels = new Map();

  await Promise.all(
    groupIds.map(async (groupId) => {
      try {
        const group = await extensionApi.tabGroups.get(groupId);
        labels.set(groupId, group?.title ?? "");
      } catch (error) {
        console.warn("Tab Garden could not read a tab group label.", error);
      }
    })
  );

  return labels;
}

async function captureWindow(windowId, includePinned) {
  const tabs = await extensionApi.tabs.query({ windowId });
  const groupLabels = await getGroupLabels(tabs);
  const fileAccessAllowed = await isFileAccessAllowed();
  const captured = [];
  let unsupportedCount = 0;
  let excludedPinnedCount = 0;
  let fileAccessBlockedCount = 0;

  for (const tab of tabs) {
    const effectiveUrl = getEffectiveTabUrl(tab);
    if (!isRestorableUrl(effectiveUrl)) {
      unsupportedCount += 1;
      continue;
    }

    if (isFileUrl(effectiveUrl) && !fileAccessAllowed) {
      unsupportedCount += 1;
      fileAccessBlockedCount += 1;
      continue;
    }

    if (tab.pinned && !includePinned) {
      excludedPinnedCount += 1;
      continue;
    }

    captured.push({
      liveTab: tab,
      storedTab: toStoredTab(tab, {
        groupLabel: groupLabels.get(tab.groupId) ?? "",
        now: Date.now()
      })
    });
  }

  return {
    tabs,
    captured,
    unsupportedCount,
    excludedPinnedCount,
    fileAccessBlockedCount
  };
}

async function scheduleNextSnoozeAlarm(state) {
  try {
    await extensionApi.alarms.clear(NEXT_SNOOZE_ALARM);
    const nextDueAt = getNextSnoozeDueAt(state);
    if (Number.isFinite(nextDueAt)) {
      await extensionApi.alarms.create(NEXT_SNOOZE_ALARM, {
        when: Math.max(nextDueAt, Date.now() + 500)
      });
    }
  } catch (error) {
    await scheduleSnoozeRecoveryAlarm();
    throw error;
  }
}

async function scheduleSnoozeRecoveryAlarm() {
  try {
    await extensionApi.alarms.create(SNOOZE_RECOVERY_ALARM, {
      when: Date.now() + RETRY_BASE_MINUTES * 60 * 1000
    });
  } catch (error) {
    console.error("Tab Garden could not install its recovery alarm.", error);
  }
}

async function labelRestoredGroups(createdTabs) {
  const groups = new Map();
  for (const item of createdTabs) {
    if (!item.record.groupLabel || item.record.pinned || !Number.isInteger(item.tab.id)) {
      continue;
    }

    const key = item.record.groupLabel;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(item.tab.id);
  }

  let failures = 0;
  let colorIndex = 0;
  for (const [label, tabIds] of groups) {
    try {
      const groupId = await extensionApi.tabs.group({ tabIds });
      await extensionApi.tabGroups.update(groupId, {
        title: label,
        color: GROUP_COLORS[colorIndex % GROUP_COLORS.length],
        collapsed: false
      });
    } catch (error) {
      failures += 1;
      console.warn("Tab Garden restored tabs but could not restore one group.", error);
    }
    colorIndex += 1;
  }

  return failures;
}

async function createTabsInCurrentWindow(records, windowId, fileAccessAllowed) {
  const existingTabs = await extensionApi.tabs.query({ windowId });
  const uniqueRecords = dedupeTabsForRestore(
    records,
    existingTabs.map(getEffectiveTabUrl)
  );
  const createdTabs = [];
  const errors = [];
  const warnings = [];

  for (const record of uniqueRecords) {
    if (isFileUrl(record.url) && !fileAccessAllowed) {
      errors.push(fileAccessError());
      continue;
    }

    try {
      const tab = await extensionApi.tabs.create({
        windowId,
        url: record.url,
        active: false,
        pinned: record.pinned
      });
      createdTabs.push({ tab, record });
    } catch (error) {
      errors.push(safeErrorMessage(error));
    }
  }

  return {
    createdTabs,
    errors,
    warnings,
    skipped: records.length - uniqueRecords.length,
    windowId
  };
}

async function createTabsInNewWindow(records, fileAccessAllowed) {
  const uniqueRecords = dedupeTabsForRestore(records);
  const createdTabs = [];
  const errors = [];
  const warnings = [];
  let newWindow = null;
  let firstCreatedIndex = -1;

  for (const [index, record] of uniqueRecords.entries()) {
    if (isFileUrl(record.url) && !fileAccessAllowed) {
      errors.push(fileAccessError());
      continue;
    }

    try {
      newWindow = await extensionApi.windows.create({
        url: record.url,
        focused: true
      });
      const tab = newWindow.tabs?.[0];
      if (!tab || !Number.isInteger(tab.id)) {
        throw new Error("The new window did not return its first tab.");
      }

      createdTabs.push({ tab, record });
      firstCreatedIndex = index;
      if (record.pinned) {
        try {
          await extensionApi.tabs.update(tab.id, { pinned: true });
          tab.pinned = true;
        } catch (error) {
          warnings.push(
            `The tab opened, but could not be pinned. ${safeErrorMessage(error)}`
          );
        }
      }
      break;
    } catch (error) {
      errors.push(safeErrorMessage(error));
    }
  }

  if (!newWindow || !Number.isInteger(newWindow.id)) {
    return {
      createdTabs,
      errors,
      warnings,
      skipped: records.length - uniqueRecords.length,
      windowId: null
    };
  }

  for (let index = firstCreatedIndex + 1; index < uniqueRecords.length; index += 1) {
    const record = uniqueRecords[index];
    if (isFileUrl(record.url) && !fileAccessAllowed) {
      errors.push(fileAccessError());
      continue;
    }

    try {
      const tab = await extensionApi.tabs.create({
        windowId: newWindow.id,
        url: record.url,
        active: false,
        pinned: record.pinned
      });
      createdTabs.push({ tab, record });
    } catch (error) {
      errors.push(safeErrorMessage(error));
    }
  }

  return {
    createdTabs,
    errors,
    warnings,
    skipped: records.length - uniqueRecords.length,
    windowId: newWindow.id
  };
}

async function restoreRecords(records, target, requestedWindowId) {
  const fileAccessAllowed = await isFileAccessAllowed();
  const result =
    target === "new"
      ? await createTabsInNewWindow(records, fileAccessAllowed)
      : await createTabsInCurrentWindow(
          records,
          await resolveWindowId(requestedWindowId),
          fileAccessAllowed
        );
  const groupFailures = await labelRestoredGroups(result.createdTabs);

  return {
    opened: result.createdTabs.length,
    skipped: result.skipped,
    failures: result.errors.length,
    warnings: result.warnings.length,
    groupFailures,
    firstError: result.errors[0] ?? "",
    windowId: result.windowId
  };
}

async function saveCurrentWindow(message, archive) {
  const windowId = await resolveWindowId(message.windowId);
  let state = await loadState();
  const capture = await captureWindow(windowId, state.settings.includePinned);
  const session = createSession({
    name: message.name,
    tabs: capture.captured.map((item) => item.storedTab),
    source: archive ? "archive" : "saved"
  });
  const retentionLimitedCount = Math.max(
    0,
    capture.captured.length - session.tabs.length
  );

  addSession(state, session);
  bumpStatistics(state, {
    sessionsSaved: 1,
    windowsArchived: archive ? 1 : 0
  });
  addHistory(state, {
    type: archive ? "archived" : "saved",
    detail: session.name,
    count: session.tabs.length
  });
  state = await saveState(state);

  if (!archive) {
    return {
      session,
      unsupportedCount: capture.unsupportedCount,
      excludedPinnedCount: capture.excludedPinnedCount,
      fileAccessBlockedCount: capture.fileAccessBlockedCount,
      retentionLimitedCount
    };
  }

  const persistedSession = state.sessions.find((item) => item.id === session.id);
  if (!persistedSession) {
    throw new Error("The archived session could not be verified in local storage.");
  }

  const savedTabsById = new Map(
    persistedSession.tabs.map((tab) => [String(tab.id), tab])
  );
  const closableTabs = capture.captured.filter(
    (item) =>
      Number.isInteger(item.liveTab.id) &&
      item.liveTab.active !== true &&
      item.liveTab.pinned !== true &&
      savedTabsById.has(String(item.storedTab.id))
  );
  let closedCount = 0;
  let closeFailures = 0;
  let revalidationSkipped = 0;

  for (const item of closableTabs) {
    try {
      const currentTab = await extensionApi.tabs.get(item.liveTab.id);
      const savedTab = savedTabsById.get(String(item.storedTab.id));
      const currentUrl = normalizeComparableUrl(getEffectiveTabUrl(currentTab));
      const savedUrl = normalizeComparableUrl(savedTab.url);
      if (
        currentTab.windowId !== windowId ||
        currentTab.active ||
        currentTab.pinned ||
        (isFileUrl(savedTab.url) && !(await isFileAccessAllowed())) ||
        !currentUrl ||
        currentUrl !== savedUrl
      ) {
        revalidationSkipped += 1;
        continue;
      }

      await extensionApi.tabs.remove(currentTab.id);
      closedCount += 1;
    } catch (error) {
      closeFailures += 1;
      console.warn("Tab Garden saved a tab but could not close it.", error);
    }
  }

  if (closedCount) {
    bumpStatistics(state, { tabsArchived: closedCount });
    try {
      await saveState(state);
    } catch (error) {
      console.error("Tab Garden could not update archive counters.", error);
      return {
        session,
        closedCount,
        closeFailures,
        revalidationSkipped,
        safetyTabKept: capture.tabs.some((tab) => tab.active === true),
        unsupportedCount: capture.unsupportedCount,
        excludedPinnedCount: capture.excludedPinnedCount,
        fileAccessBlockedCount: capture.fileAccessBlockedCount,
        retentionLimitedCount,
        warningMessage:
          "The tabs were safely saved and closed, but archive counters could not be updated."
      };
    }
  }

  return {
    session,
    closedCount,
    closeFailures,
    revalidationSkipped,
    safetyTabKept: capture.tabs.some((tab) => tab.active === true),
    unsupportedCount: capture.unsupportedCount,
    excludedPinnedCount: capture.excludedPinnedCount,
    fileAccessBlockedCount: capture.fileAccessBlockedCount,
    retentionLimitedCount
  };
}

async function groupTabIdsIndividually(tabIds, windowId) {
  let groupId = null;
  let groupedCount = 0;

  for (const tabId of tabIds) {
    try {
      groupId =
        groupId === null
          ? await extensionApi.tabs.group({
              tabIds: [tabId],
              createProperties: { windowId }
            })
          : await extensionApi.tabs.group({ tabIds: [tabId], groupId });
      groupedCount += 1;
    } catch (error) {
      console.warn("Tab Garden skipped a tab that could not be grouped.", error);
    }
  }

  return { groupId, groupedCount };
}

async function groupCurrentWindow(message) {
  const windowId = await resolveWindowId(message.windowId);
  const tabs = await extensionApi.tabs.query({ windowId });
  const buckets = new Map();
  let skippedCount = 0;

  for (const tab of tabs) {
    const domain = getDomainGroup(getEffectiveTabUrl(tab));
    if (!domain || tab.pinned || !Number.isInteger(tab.id)) {
      skippedCount += 1;
      continue;
    }

    if (!buckets.has(domain.key)) {
      buckets.set(domain.key, { label: domain.label, tabIds: [] });
    }
    buckets.get(domain.key).tabIds.push(tab.id);
  }

  let groupedTabs = 0;
  let groupedDomains = 0;
  let failureCount = 0;
  let colorIndex = 0;

  for (const bucket of buckets.values()) {
    let groupId = null;
    let bucketGroupedCount = 0;
    try {
      groupId = await extensionApi.tabs.group({
        tabIds: bucket.tabIds,
        createProperties: { windowId }
      });
      bucketGroupedCount = bucket.tabIds.length;
    } catch (error) {
      console.warn("Tab Garden is retrying a tab group one tab at a time.", error);
      const fallback = await groupTabIdsIndividually(bucket.tabIds, windowId);
      groupId = fallback.groupId;
      bucketGroupedCount = fallback.groupedCount;
      failureCount += bucket.tabIds.length - fallback.groupedCount;
    }

    if (groupId !== null && bucketGroupedCount > 0) {
      try {
        await extensionApi.tabGroups.update(groupId, {
          title: bucket.label.slice(0, 80),
          color: GROUP_COLORS[colorIndex % GROUP_COLORS.length],
          collapsed: false
        });
      } catch (error) {
        failureCount += 1;
        console.warn("Tab Garden grouped tabs but could not label one group.", error);
      }
      groupedDomains += 1;
      groupedTabs += bucketGroupedCount;
    }
    colorIndex += 1;
  }

  if (groupedDomains) {
    try {
      const state = await loadState();
      bumpStatistics(state, { domainsGrouped: groupedDomains });
      addHistory(state, {
        type: "grouped",
        detail: "Grouped the current window",
        count: groupedTabs
      });
      await saveState(state);
    } catch (error) {
      console.error("Tab Garden could not update grouping counters.", error);
      return {
        groupedTabs,
        groupedDomains,
        skippedCount,
        failureCount,
        warningMessage:
          "The tabs were grouped, but activity counters could not be updated."
      };
    }
  }

  return { groupedTabs, groupedDomains, skippedCount, failureCount };
}

async function snoozeTab(message) {
  if (!Number.isInteger(message.tabId)) {
    throw new Error("Tab Garden could not identify the current tab.");
  }

  const tab = await extensionApi.tabs.get(message.tabId);
  const effectiveUrl = getEffectiveTabUrl(tab);
  if (!isRestorableUrl(effectiveUrl)) {
    throw new Error(getUnsupportedUrlReason(effectiveUrl));
  }
  if (isFileUrl(effectiveUrl) && !(await isFileAccessAllowed())) {
    throw new Error(fileAccessError());
  }

  const dueAt = calculateSnoozeTime(message.presetId);
  const groupLabels = await getGroupLabels([tab]);
  const state = await loadState();
  if (state.snoozes.length >= MAX_SNOOZES) {
    throw new Error(
      `Tab Garden already has ${MAX_SNOOZES} snoozed tabs. Restore or cancel one first.`
    );
  }

  const previousState = structuredClone(state);
  const snooze = createSnooze({
    tab: toStoredTab(tab, {
      groupLabel: groupLabels.get(tab.groupId) ?? ""
    }),
    dueAt
  });
  addSnooze(state, snooze);
  bumpStatistics(state, { tabsSnoozed: 1 });
  addHistory(state, {
    type: "snoozed",
    detail: "Snoozed a tab",
    count: 1
  });
  await saveState(state);

  try {
    const currentTab = await extensionApi.tabs.get(tab.id);
    if (
      normalizeComparableUrl(getEffectiveTabUrl(currentTab)) !==
      normalizeComparableUrl(snooze.tab.url)
    ) {
      throw new Error("The tab changed while it was being snoozed.");
    }
    if (isFileUrl(snooze.tab.url) && !(await isFileAccessAllowed())) {
      throw new Error(fileAccessError());
    }

    const windowTabs = await extensionApi.tabs.query({ windowId: tab.windowId });
    if (windowTabs.length === 1) {
      await extensionApi.tabs.create({ windowId: tab.windowId, active: true });
    }
    await extensionApi.tabs.remove(tab.id);
  } catch (error) {
    try {
      await saveState(previousState);
    } catch (rollbackError) {
      throw new Error(
        "The tab stayed open, but its snooze could not be rolled back. Open the garden to review it."
      );
    }
    throw new Error(
      `The tab stayed open and was not snoozed. ${safeErrorMessage(error)}`
    );
  }

  try {
    await scheduleNextSnoozeAlarm(state);
    return { snooze };
  } catch (error) {
    console.error("Tab Garden installed a recovery alarm for this snooze.", error);
    return {
      snooze,
      warningMessage:
        "The tab was snoozed. Its primary alarm could not be set, so a recovery check was scheduled."
    };
  }
}

async function processDueSnoozes() {
  const state = await loadState();
  const now = Date.now();
  let reconciliationChanged = false;
  state.snoozes = state.snoozes.filter((snooze) => {
    if (snooze.status === "restored") {
      reconciliationChanged = true;
      return false;
    }
    if (snooze.status === "restoring") {
      snooze.status = "attention";
      snooze.lastError =
        "An earlier restore was interrupted. Restore again or cancel after checking your open tabs.";
      reconciliationChanged = true;
    }
    return true;
  });
  if (reconciliationChanged) {
    try {
      await saveState(state);
    } catch (error) {
      await scheduleSnoozeRecoveryAlarm();
      throw error;
    }
  }

  const dueSnoozes = state.snoozes.filter(
    (snooze) => snooze.status === "scheduled" && snooze.dueAt <= now
  );
  const fileAccessAllowed = await isFileAccessAllowed();
  let openTabs = [];
  try {
    openTabs = await extensionApi.tabs.query({});
  } catch (error) {
    console.warn("Tab Garden could not check open tabs before waking snoozes.", error);
  }
  const openUrls = new Set(
    openTabs
      .map((tab) => normalizeComparableUrl(getEffectiveTabUrl(tab)))
      .filter(Boolean)
  );
  let awakenedCount = 0;
  let failureCount = 0;

  for (const snooze of dueSnoozes) {
    snooze.status = "restoring";
    snooze.restoreStartedAt = now;
    snooze.restoredAt = null;
    snooze.lastError = "";
    try {
      await saveState(state);
    } catch (error) {
      await scheduleSnoozeRecoveryAlarm();
      throw error;
    }

    let comparableUrl = null;
    try {
      comparableUrl = normalizeComparableUrl(snooze.tab.url);
      if (comparableUrl && openUrls.has(comparableUrl)) {
        openUrls.add(comparableUrl);
      } else {
        if (isFileUrl(snooze.tab.url) && !fileAccessAllowed) {
          throw new Error(fileAccessError());
        }

        const tab = await extensionApi.tabs.create({
          url: snooze.tab.url,
          active: false,
          pinned: snooze.tab.pinned
        });

        if (
          snooze.tab.groupLabel &&
          !snooze.tab.pinned &&
          Number.isInteger(tab?.id)
        ) {
          try {
            const groupId = await extensionApi.tabs.group({ tabIds: [tab.id] });
            await extensionApi.tabGroups.update(groupId, {
              title: snooze.tab.groupLabel,
              color: "purple",
              collapsed: false
            });
          } catch (error) {
            console.warn(
              "Tab Garden reopened a tab without its former group.",
              error
            );
          }
        }

        if (comparableUrl) {
          openUrls.add(comparableUrl);
        }
      }

      snooze.status = "restored";
      snooze.restoredAt = Date.now();
      snooze.lastAttemptAt = snooze.restoredAt;
      await saveState(state);
      state.snoozes = state.snoozes.filter((item) => item.id !== snooze.id);
      awakenedCount += 1;
    } catch (error) {
      if (snooze.status === "restored") {
        await scheduleSnoozeRecoveryAlarm();
        throw error;
      }
      snooze.attempts += 1;
      snooze.lastAttemptAt = now;
      snooze.lastError = safeErrorMessage(error);
      snooze.status = "scheduled";
      snooze.restoreStartedAt = null;
      snooze.restoredAt = null;
      const retryMinutes = Math.min(
        60,
        RETRY_BASE_MINUTES * 2 ** Math.min(snooze.attempts - 1, 4)
      );
      snooze.dueAt = now + retryMinutes * 60 * 1000;
      try {
        await saveState(state);
      } catch (saveError) {
        await scheduleSnoozeRecoveryAlarm();
        throw saveError;
      }
      failureCount += 1;
    }
  }

  if (awakenedCount) {
    bumpStatistics(state, { tabsAwakened: awakenedCount });
    addHistory(state, {
      type: "awakened",
      detail: "Reopened due snoozes",
      count: awakenedCount
    });
  }

  if (failureCount) {
    addHistory(state, {
      type: "error",
      detail: "Some due tabs could not be reopened and will retry",
      count: failureCount
    });
  }

  try {
    if (dueSnoozes.length) {
      await saveState(state);
    }
    await scheduleNextSnoozeAlarm(state);
    await extensionApi.alarms.clear(SNOOZE_RECOVERY_ALARM);
  } catch (error) {
    await scheduleSnoozeRecoveryAlarm();
    throw error;
  }
  return { awakenedCount, failureCount };
}

async function restoreSession(message) {
  const state = await loadState();
  const session = state.sessions.find((item) => item.id === message.sessionId);
  if (!session) {
    throw new Error("That saved session no longer exists.");
  }

  const target = VALID_RESTORE_TARGETS.has(message.target)
    ? message.target
    : state.settings.restoreTarget;
  const result = await restoreRecords(session.tabs, target, message.windowId);

  if (result.opened) {
    bumpStatistics(state, { tabsRestored: result.opened });
    addHistory(state, {
      type: "restored",
      detail: session.name,
      count: result.opened
    });
    try {
      await saveState(state);
    } catch (error) {
      console.error("Tab Garden could not update restore counters.", error);
      return addResultWarning(
        result,
        "The tabs opened successfully, but activity counters could not be updated."
      );
    }
  }

  return { ...result, sessionName: session.name };
}

async function restoreSessionTab(message) {
  const state = await loadState();
  const session = state.sessions.find((item) => item.id === message.sessionId);
  const tab = session?.tabs.find((item) => item.id === message.tabId);
  if (!session || !tab) {
    throw new Error("That saved tab no longer exists.");
  }

  const target = VALID_RESTORE_TARGETS.has(message.target)
    ? message.target
    : state.settings.restoreTarget;
  const result = await restoreRecords([tab], target, message.windowId);

  if (result.opened) {
    bumpStatistics(state, { tabsRestored: result.opened });
    addHistory(state, {
      type: "restored",
      detail: `Restored one tab from ${session.name}`,
      count: result.opened
    });
    try {
      await saveState(state);
    } catch (error) {
      console.error("Tab Garden could not update restore counters.", error);
      return addResultWarning(
        result,
        "The tab opened successfully, but activity counters could not be updated."
      );
    }
  }

  return result;
}

async function restoreSnooze(message) {
  const state = await loadState();
  const snooze = state.snoozes.find((item) => item.id === message.snoozeId);
  if (!snooze) {
    throw new Error("That snoozed tab no longer exists.");
  }
  if (snooze.status === "restoring") {
    throw new Error("That snooze is already being restored. Check again shortly.");
  }
  if (snooze.status === "restored") {
    state.snoozes = state.snoozes.filter((item) => item.id !== snooze.id);
    try {
      await saveState(state);
      await scheduleNextSnoozeAlarm(state);
      return {
        opened: 0,
        skipped: 1,
        failures: 0,
        warningMessage:
          "This tab was already restored. Its stale snooze has been cleaned up."
      };
    } catch (error) {
      await scheduleSnoozeRecoveryAlarm();
      return {
        opened: 0,
        skipped: 1,
        failures: 0,
        warningMessage:
          "This tab was already restored. Its stale snooze is still being cleaned up."
      };
    }
  }

  const target = VALID_RESTORE_TARGETS.has(message.target)
    ? message.target
    : state.settings.restoreTarget;
  snooze.status = "restoring";
  snooze.restoreStartedAt = Date.now();
  snooze.restoredAt = null;
  snooze.lastError = "";
  await saveState(state);

  let result;
  try {
    result = await restoreRecords([snooze.tab], target, message.windowId);
  } catch (error) {
    snooze.status = "scheduled";
    snooze.restoreStartedAt = null;
    snooze.lastAttemptAt = Date.now();
    snooze.lastError = safeErrorMessage(error);
    snooze.attempts += 1;
    try {
      await saveState(state);
      await scheduleNextSnoozeAlarm(state);
    } catch (saveError) {
      await scheduleSnoozeRecoveryAlarm();
    }
    throw error;
  }

  if (!result.opened && !result.skipped) {
    snooze.status = "scheduled";
    snooze.restoreStartedAt = null;
    snooze.lastAttemptAt = Date.now();
    snooze.lastError = result.firstError || "The browser could not restore this tab.";
    snooze.attempts += 1;
    const restoreError = snooze.lastError;
    try {
      await saveState(state);
      await scheduleNextSnoozeAlarm(state);
    } catch (saveError) {
      console.error("Tab Garden could not save a failed restore attempt.", saveError);
      await scheduleSnoozeRecoveryAlarm();
      throw new Error(
        `${restoreError} The retry state could not be saved, so recovery is scheduled.`
      );
    }
    throw new Error(restoreError);
  }

  snooze.status = "restored";
  snooze.restoredAt = Date.now();
  snooze.lastAttemptAt = snooze.restoredAt;
  if (result.opened) {
    bumpStatistics(state, { tabsRestored: result.opened });
  }
  addHistory(state, {
    type: "restored",
    detail: "Restored a snoozed tab early",
    count: result.opened
  });
  try {
    await saveState(state);
  } catch (error) {
    console.error("Tab Garden could not confirm snooze restoration.", error);
    await scheduleSnoozeRecoveryAlarm();
    return addResultWarning(
      result,
      "The tab opened, but cleanup could not be confirmed. Check this snooze before restoring again."
    );
  }

  state.snoozes = state.snoozes.filter((item) => item.id !== snooze.id);
  try {
    await saveState(state);
    await scheduleNextSnoozeAlarm(state);
    return result;
  } catch (error) {
    console.error("Tab Garden will retry snooze cleanup after a restore.", error);
    await scheduleSnoozeRecoveryAlarm();
    return addResultWarning(
      result,
      "The tab opened successfully, but snooze cleanup will retry in the background."
    );
  }
}

async function mutateLibrary(message) {
  const state = await loadState();

  if (message.type === "rename-session") {
    const session = state.sessions.find((item) => item.id === message.sessionId);
    if (!session) {
      throw new Error("That saved session no longer exists.");
    }
    session.name = normalizeSessionName(message.name);
    session.updatedAt = Date.now();
    await saveState(state);
    return { session };
  }

  if (message.type === "delete-session") {
    const exists = state.sessions.some((item) => item.id === message.sessionId);
    if (!exists) {
      throw new Error("That saved session no longer exists.");
    }
    state.sessions = state.sessions.filter((item) => item.id !== message.sessionId);
    await saveState(state);
    return {};
  }

  if (message.type === "delete-snooze") {
    const exists = state.snoozes.some((item) => item.id === message.snoozeId);
    if (!exists) {
      throw new Error("That snoozed tab no longer exists.");
    }
    state.snoozes = state.snoozes.filter((item) => item.id !== message.snoozeId);
    await saveState(state);
    try {
      await scheduleNextSnoozeAlarm(state);
      return {};
    } catch (error) {
      console.error("Tab Garden will resynchronize alarms after cancellation.", error);
      return {
        warningMessage:
          "The snooze was canceled, but the remaining alarm schedule will resync shortly."
      };
    }
  }

  if (message.type === "clear-sessions") {
    const removedCount = state.sessions.length;
    state.sessions = [];
    await saveState(state);
    return { removedCount };
  }

  if (message.type === "clear-history") {
    const removedCount = state.history.length;
    state.history = [];
    state.statistics = createDefaultStatistics();
    await saveState(state);
    return { removedCount };
  }

  if (message.type === "update-settings") {
    if (typeof message.includePinned === "boolean") {
      state.settings.includePinned = message.includePinned;
    }
    if (VALID_RESTORE_TARGETS.has(message.restoreTarget)) {
      state.settings.restoreTarget = message.restoreTarget;
    }
    await saveState(state);
    return { settings: state.settings };
  }

  throw new Error("Tab Garden received an unknown library action.");
}

async function handleMessage(message) {
  switch (message?.type) {
    case "save-window":
      return saveCurrentWindow(message, false);
    case "archive-window":
      return saveCurrentWindow(message, true);
    case "group-window":
      return groupCurrentWindow(message);
    case "snooze-tab":
      return snoozeTab(message);
    case "restore-session":
      return restoreSession(message);
    case "restore-session-tab":
      return restoreSessionTab(message);
    case "restore-snooze":
      return restoreSnooze(message);
    case "rename-session":
    case "delete-session":
    case "delete-snooze":
    case "clear-sessions":
    case "clear-history":
    case "update-settings":
      return mutateLibrary(message);
    default:
      throw new Error("Tab Garden received an unknown action.");
  }
}

extensionApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void queueOperation(() => handleMessage(message))
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => {
      console.error("Tab Garden action failed.", error);
      sendResponse({ ok: false, error: safeErrorMessage(error) });
    });
  return true;
});

extensionApi.runtime.onInstalled.addListener((details) => {
  void queueOperation(async () => {
    await processDueSnoozes();
    if (details.reason === "install") {
      await extensionApi.runtime.openOptionsPage();
    }
  }).catch((error) => {
    console.error("Tab Garden could not finish installation.", error);
  });
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueOperation(processDueSnoozes).catch((error) => {
    console.error("Tab Garden could not restore its snooze alarm.", error);
  });
});

extensionApi.alarms.onAlarm.addListener((alarm) => {
  if (
    alarm.name !== NEXT_SNOOZE_ALARM &&
    alarm.name !== SNOOZE_RECOVERY_ALARM
  ) {
    return;
  }
  void queueOperation(processDueSnoozes).catch(async (error) => {
    await scheduleSnoozeRecoveryAlarm();
    console.error("Tab Garden could not process due snoozes.", error);
  });
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STATE_KEY]?.newValue) {
    return;
  }

  const state = sanitizeState(changes[STATE_KEY].newValue);
  void queueOperation(() => scheduleNextSnoozeAlarm(state)).catch((error) => {
    console.error("Tab Garden could not synchronize its snooze alarm.", error);
  });
});

void queueOperation(processDueSnoozes).catch((error) => {
  console.error("Tab Garden could not initialize.", error);
});
