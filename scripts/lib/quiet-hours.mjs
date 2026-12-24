/**
 * The night on the user's clock, when nothing that can wait is sent
 * (`quietHours` in config/schedules.json; the stock watch has its own).
 */
export const DEFAULT_QUIET_HOURS = Object.freeze({ start: "22:00", end: "07:00" });

/** Whether `now` falls in the quiet hours, which may run past midnight. */
export function inQuietHours(now, { quietHours = DEFAULT_QUIET_HOURS, timezone }) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  const time = `${parts.hour}:${parts.minute}`;
  const { start, end } = quietHours;
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}
