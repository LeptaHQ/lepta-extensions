import {
  MINUTE_MS,
  dateMinuteToTimestamp,
  getBlockWindow,
  localDateKey
} from "./core.js";

export const NEXT_EVENT_ALARM_PREFIX = "timebox-next-event:";
export const EVENT_DELIVERY_TOLERANCE_MS = 2 * MINUTE_MS;
export const ALARM_TIME_MATCH_TOLERANCE_MS = 1_500;

export function alarmNameForSchedule(schedule) {
  return schedule ? `${NEXT_EVENT_ALARM_PREFIX}${schedule.token}` : null;
}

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

function isTimelineEventValid(event, state, scheduledWhen) {
  if (event.kind === "rollover") {
    if (!state.settings.rolloverIncomplete) {
      return false;
    }
    const expectedDate = localDateKey(scheduledWhen);
    let expectedWhen;
    try {
      expectedWhen = dateMinuteToTimestamp(expectedDate, 0) + 1_000;
    } catch {
      return false;
    }
    return event.date === expectedDate && event.when === expectedWhen;
  }

  const block = state.blocks.find((candidate) => candidate.id === event.blockId);
  if (!block) {
    return false;
  }
  let startAt;
  let endAt;
  try {
    ({ startAt, endAt } = getBlockWindow(block));
  } catch {
    return false;
  }

  if (event.kind === "reminder") {
    return (
      block.status === "planned" &&
      state.settings.remindersEnabled &&
      state.settings.reminderLeadMinutes > 0 &&
      event.when ===
        startAt - state.settings.reminderLeadMinutes * MINUTE_MS &&
      event.when === scheduledWhen
    );
  }
  if (event.kind === "start") {
    return (
      block.status === "planned" &&
      event.when === startAt &&
      event.when === scheduledWhen
    );
  }
  if (event.kind === "end") {
    return (
      (block.status === "planned" || block.status === "active") &&
      event.when === endAt &&
      event.when === scheduledWhen
    );
  }
  return false;
}

export function validateDueSchedule({
  alarm,
  schedule,
  state,
  now = Date.now()
}) {
  if (
    !schedule ||
    !Number.isFinite(schedule.when) ||
    typeof schedule.token !== "string" ||
    !Array.isArray(schedule.events)
  ) {
    return { valid: false, reason: "missing-schedule", events: [] };
  }
  if (alarm?.name !== alarmNameForSchedule(schedule)) {
    return { valid: false, reason: "token-mismatch", events: [] };
  }
  if (
    !Number.isFinite(alarm?.scheduledTime) ||
    Math.abs(alarm.scheduledTime - schedule.when) >
      ALARM_TIME_MATCH_TOLERANCE_MS
  ) {
    return { valid: false, reason: "time-mismatch", events: [] };
  }
  if (
    now < schedule.when - ALARM_TIME_MATCH_TOLERANCE_MS ||
    now - schedule.when > EVENT_DELIVERY_TOLERANCE_MS
  ) {
    return { valid: false, reason: "outside-delivery-window", events: [] };
  }

  const events = schedule.events.filter((event) =>
    isTimelineEventValid(event, state, schedule.when)
  );
  return {
    valid: events.length > 0,
    reason: events.length ? null : "superseded-events",
    events
  };
}
