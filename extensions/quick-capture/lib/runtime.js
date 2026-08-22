export const RETENTION_ALARM = "quick-capture-retention";
export const RETENTION_PERIOD_MINUTES = 24 * 60;

export async function ensureRetentionAlarm(alarms, { rebuild = false } = {}) {
  if (rebuild) {
    await alarms.clear(RETENTION_ALARM);
  } else if (await alarms.get(RETENTION_ALARM)) {
    return { created: false, rebuilt: false };
  }

  await alarms.create(RETENTION_ALARM, {
    delayInMinutes: RETENTION_PERIOD_MINUTES,
    periodInMinutes: RETENTION_PERIOD_MINUTES
  });
  return { created: true, rebuilt: rebuild };
}

export async function handleRetentionAlarm(
  alarm,
  { runRetention, syncBadge }
) {
  if (alarm?.name !== RETENTION_ALARM) {
    return false;
  }

  await runRetention();
  await syncBadge();
  return true;
}
