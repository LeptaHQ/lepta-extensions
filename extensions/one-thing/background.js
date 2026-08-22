import {
  STATE_KEY,
  applyDailyRollover,
  finishTimer,
  nextLocalMidnight,
  reduceStateAction
} from "./lib/core.js";
import {
  STATE_ACTION_MESSAGE,
  extensionApi,
  updateState
} from "./lib/storage.js";

export const TIMER_ALARM = "one-thing-timer-finished";
export const DAY_ALARM = "one-thing-local-day";

let reconcileQueue = Promise.resolve();

async function scheduleAlarms(state) {
  await Promise.all([
    extensionApi.alarms.clear(TIMER_ALARM),
    extensionApi.alarms.clear(DAY_ALARM)
  ]);

  extensionApi.alarms.create(DAY_ALARM, {
    when: nextLocalMidnight(Date.now()) + 250
  });

  if (
    state.timer.status === "running" &&
    Number.isFinite(state.timer.endsAt) &&
    state.timer.endsAt > Date.now()
  ) {
    extensionApi.alarms.create(TIMER_ALARM, { when: state.timer.endsAt });
  }
}

async function reconcile() {
  const next = await updateState(
    (state) => applyDailyRollover(state),
    { saveUnchanged: false }
  );
  await scheduleAlarms(next);
}

function queueReconcile() {
  reconcileQueue = reconcileQueue
    .catch(() => undefined)
    .then(reconcile)
    .catch((error) => {
      console.error("One Thing could not reconcile its background state.", error);
    });
  return reconcileQueue;
}

extensionApi.runtime.onInstalled.addListener(() => {
  void queueReconcile();
});

extensionApi.runtime.onStartup.addListener(() => {
  void queueReconcile();
});

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]?.newValue) {
    void queueReconcile();
  }
});

extensionApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== STATE_ACTION_MESSAGE) {
    return false;
  }

  void updateState((state) =>
    reduceStateAction(state, message.action, Date.now())
  )
    .then((nextState) => {
      sendResponse({ ok: true, state: nextState });
    })
    .catch((error) => {
      console.error("One Thing could not apply a state action.", error);
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "The change could not be saved."
      });
    });
  return true;
});

extensionApi.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TIMER_ALARM) {
    void updateState((state) => {
      const now = Date.now();
      if (state.timer.status !== "running" || state.timer.endsAt > now) {
        return state;
      }
      if (
        Number.isFinite(alarm.scheduledTime) &&
        Math.abs(state.timer.endsAt - alarm.scheduledTime) > 1_000
      ) {
        return state;
      }
      return finishTimer(state, now);
    })
      .then(queueReconcile)
      .catch((error) => {
        console.error("One Thing could not finish the focus timer.", error);
      });
    return;
  }

  if (alarm.name === DAY_ALARM) {
    void updateState((state) => applyDailyRollover(state, Date.now()))
      .then(queueReconcile)
      .catch((error) => {
        console.error("One Thing could not process the new local day.", error);
      });
  }
});

void queueReconcile();
