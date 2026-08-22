import {
  SCHEDULED_EVENT_KEY,
  STATE_KEY,
  selectNextEventBatch
} from "./lib/core.js";
import {
  NEXT_EVENT_ALARM_PREFIX,
  alarmNameForSchedule,
  notificationForEvent,
  validateDueSchedule
} from "./lib/alarms.js";
import {
  createSerializedStateProcessor,
  serializeCommandError
} from "./lib/commands.js";
import {
  STATE_COMMAND_MESSAGE,
  extensionApi,
  loadScheduledEvent,
  loadState,
  saveScheduledEvent,
  saveState
} from "./lib/storage.js";

export { NEXT_EVENT_ALARM_PREFIX };
export const TIME_ZONE_RECHECK_ALARM = "timebox-time-zone-recheck";

let rebuildQueue = Promise.resolve();

const processStateCommand = createSerializedStateProcessor({
  load: () => loadState(),
  save: (state, now) => saveState(state, { now })
});

async function clearNextEventAlarms() {
  const alarms = await extensionApi.alarms.getAll();
  await Promise.all(
    alarms
      .filter((alarm) => alarm.name.startsWith(NEXT_EVENT_ALARM_PREFIX))
      .map((alarm) => extensionApi.alarms.clear(alarm.name))
  );
}

async function rebuildAlarm(now = Date.now()) {
  const state = await loadState({ now });
  const schedule = selectNextEventBatch(state, now);
  await clearNextEventAlarms();
  await saveScheduledEvent(schedule);
  if (schedule) {
    extensionApi.alarms.create(alarmNameForSchedule(schedule), {
      when: schedule.when
    });
  }
  return schedule;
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

async function runMaintenance() {
  return processStateCommand({ name: "maintenance" });
}

async function createDueNotifications(events, schedule, state) {
  if (!state.settings.notificationsEnabled) {
    return;
  }
  for (const event of events) {
    if (event.kind === "rollover") {
      continue;
    }
    const block = state.blocks.find(
      (candidate) => candidate.id === event.blockId
    );
    const notification = notificationForEvent(
      event,
      block,
      state.settings.reminderLeadMinutes
    );
    if (!notification) {
      continue;
    }
    await extensionApi.notifications.create(
      `timebox-${schedule.token}-${event.kind}-${event.blockId}`,
      {
        type: "basic",
        iconUrl: "assets/icon-128.png",
        title: notification.title,
        message: notification.message,
        priority: 1
      }
    );
  }
}

async function handleAlarm(alarm) {
  if (alarm.name === TIME_ZONE_RECHECK_ALARM) {
    await runMaintenance();
    await queueRebuild();
    return;
  }
  if (!alarm.name.startsWith(NEXT_EVENT_ALARM_PREFIX)) {
    return;
  }

  const now = Date.now();
  const [schedule, stateResponse] = await Promise.all([
    loadScheduledEvent(),
    processStateCommand({ name: "get-state" })
  ]);
  const state = stateResponse.state;
  const due = validateDueSchedule({ alarm, schedule, state, now });
  if (due.valid) {
    await createDueNotifications(due.events, schedule, state);
  } else {
    console.info(`Timebox suppressed a ${due.reason} alarm.`);
  }

  await runMaintenance();
  const firedAt = schedule?.when ?? alarm.scheduledTime ?? now;
  await queueRebuild(Math.max(Date.now(), firedAt + 1));
}

extensionApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== STATE_COMMAND_MESSAGE) {
    return false;
  }
  void processStateCommand(message.command)
    .then(({ state, result }) => {
      sendResponse({ ok: true, state, result });
    })
    .catch((error) => {
      sendResponse({ ok: false, error: serializeCommandError(error) });
    });
  return true;
});

extensionApi.runtime.onInstalled.addListener((details) => {
  void runMaintenance().then(() => queueRebuild());
  void ensureTimeZoneRecheck();
  if (details.reason === "install") {
    void extensionApi.runtime.openOptionsPage();
  }
});

extensionApi.runtime.onStartup.addListener(() => {
  void runMaintenance().then(() => queueRebuild());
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

void runMaintenance()
  .then(() => queueRebuild())
  .catch((error) => {
    console.error("Timebox could not initialize its local state.", error);
  });
void ensureTimeZoneRecheck().catch((error) => {
  console.error("Timebox could not schedule its time-zone recheck.", error);
});
