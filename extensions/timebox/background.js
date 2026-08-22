import {
  SCHEDULED_EVENT_KEY,
  STATE_KEY,
  selectNextEvent
} from "./lib/core.js";
import {
  extensionApi,
  loadScheduledEvent,
  loadState,
  saveScheduledEvent
} from "./lib/storage.js";

export const NEXT_EVENT_ALARM = "timebox-next-event";
export const TIME_ZONE_RECHECK_ALARM = "timebox-time-zone-recheck";

let rebuildQueue = Promise.resolve();

export function notificationForEvent(event, block, leadMinutes) {
  if (!event || !block) {
    return null;
  }
  if (event.kind === "reminder") {
    return {
      title: `${block.label} starts soon`,
      message: `Your block starts in ${leadMinutes} minute${leadMinutes === 1 ? "" : "s"}.`
    };
  }
  if (event.kind === "start") {
    return {
      title: "Timebox starts now",
      message: block.label
    };
  }
  if (event.kind === "end") {
    return {
      title: "Timebox complete",
      message: `${block.label} has reached its planned end.`
    };
  }
  return null;
}

async function rebuildAlarm(now = Date.now()) {
  const state = await loadState({ maintain: true, now });
  const event = selectNextEvent(state, now);
  await extensionApi.alarms.clear(NEXT_EVENT_ALARM);
  await saveScheduledEvent(event);
  if (event) {
    extensionApi.alarms.create(NEXT_EVENT_ALARM, { when: event.when });
  }
  return event;
}

async function ensureTimeZoneRecheck() {
  const existing = await extensionApi.alarms.get(TIME_ZONE_RECHECK_ALARM);
  if (!existing) {
    extensionApi.alarms.create(TIME_ZONE_RECHECK_ALARM, {
      delayInMinutes: 30,
      periodInMinutes: 30
    });
  }
}

function queueRebuild(now = Date.now()) {
  const operation = rebuildQueue.then(() => rebuildAlarm(now));
  rebuildQueue = operation.catch((error) => {
    console.error("Timebox could not rebuild its next alarm.", error);
  });
  return operation;
}

async function handleAlarm(alarm) {
  if (alarm.name === TIME_ZONE_RECHECK_ALARM) {
    await queueRebuild();
    return;
  }
  if (alarm.name !== NEXT_EVENT_ALARM) {
    return;
  }
  const [event, state] = await Promise.all([
    loadScheduledEvent(),
    loadState({ maintain: true })
  ]);
  if (
    event &&
    state.settings.notificationsEnabled &&
    event.kind !== "rollover"
  ) {
    const block = state.blocks.find((candidate) => candidate.id === event.blockId);
    const notification = notificationForEvent(
      event,
      block,
      state.settings.reminderLeadMinutes
    );
    if (notification) {
      await extensionApi.notifications.create(`timebox-${event.kind}-${event.blockId}`, {
        type: "basic",
        iconUrl: "assets/icon-128.png",
        title: notification.title,
        message: notification.message,
        priority: 1
      });
    }
  }
  const firedAt = event?.when ?? alarm.scheduledTime ?? Date.now();
  await queueRebuild(Math.max(Date.now(), firedAt + 1_000));
}

extensionApi.runtime.onInstalled.addListener((details) => {
  void queueRebuild();
  void ensureTimeZoneRecheck();
  if (details.reason === "install") {
    void extensionApi.runtime.openOptionsPage();
  }
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueRebuild();
  void ensureTimeZoneRecheck();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (
    areaName === "local" &&
    changes[STATE_KEY] &&
    !changes[SCHEDULED_EVENT_KEY]
  ) {
    void queueRebuild();
    void ensureTimeZoneRecheck().catch((error) => {
      console.error("Timebox could not schedule its time-zone recheck.", error);
    });
  }
});

extensionApi.alarms.onAlarm.addListener((alarm) => {
  void handleAlarm(alarm).catch((error) => {
    console.error("Timebox could not process its scheduled event.", error);
    void queueRebuild();
  });
});

void queueRebuild();
