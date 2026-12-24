/**
 * The night on the user's clock, when nothing that can wait is sent
 * (`quietHours` in config/schedules.json; the stock watch has its own).
 */
export const DEFAULT_QUIET_HOURS = Object.freeze({ start: "22:00", end: "07:00" });

/** Whether `now` falls in the quiet hours, which may run past midnight. */
export function inQuietHours(now, { quietHours, timezone }) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  return isQuietTime(`${parts.hour}:${parts.minute}`, quietHours);
}

/**
 * Whether what a scheduled job has to say waits for the morning. It does at
 * night, when the job runs late because the computer slept, unless the user has
 * put the job's own time there: then that is when they want it.
 * @param cronOf resolves to the job's cron expression, from the live scheduler
 */
export async function waitsForMorning(now, { quietHours, timezone, cronOf }) {
  if (!inQuietHours(now, { quietHours, timezone })) return false;
  try {
    const [, minute, hour] = /^(\d{1,2}) (\d{1,2}) /.exec((await cronOf()) ?? "") ?? [];
    return hour === undefined || !isQuietTime(`${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`, quietHours);
  } catch {
    return true;
  }
}

function isQuietTime(time, { start, end } = DEFAULT_QUIET_HOURS) {
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}
