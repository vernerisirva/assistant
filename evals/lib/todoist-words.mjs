/**
 * What Todoist understands in words, as far as Hilla writes it: due dates and filters. What this can't read is refused with
 * 400, as Todoist does. Such an answer shows in the commands' output, and is then a gap here and no mistake of Hilla's.
 */
import { addDays, dayNamed, weekdayOf } from "./clock.mjs";

const refuse = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};

/** A due date in words, with the time and a repetition if it has them. */
export function readDue(words, { today, timezone }) {
  const text = String(words).trim().toLowerCase();
  const [whole = "", hour, minutes, half] = text.match(/(?:^|\s)(?:at |kl\.? ?|klo ?)?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)$/) ?? text.match(/(?:^|\s)(?:at |kl\.? ?|klo ?)?(\d{1,2})[:.](\d{2})$/) ?? [];
  const day = text.slice(0, text.length - whole.length).trim();
  const [, repeated] = day.match(/^(?:every|varje|joka)!? (.+)$/) ?? [];
  const date = repeated ? firstOf(repeated, today) : day === "" && whole ? today : dayNamed(day, today);
  if (!date) refuse(`Date is invalid: ${words}`);
  const hours = half ? (Number(hour) % 12) + (half === "pm" ? 12 : 0) : Number(hour);
  const time = whole ? `T${String(hours).padStart(2, "0")}:${minutes ?? "00"}:00` : "";
  return { date: `${date}${time}`, string: String(words), lang: "en", is_recurring: Boolean(repeated), timezone: null, ...(time ? { zone: timezone } : {}) };
}

/** The first day of something that comes again. */
function firstOf(repeated, today) {
  if (/^(?:(?:\d+|other) )?(?:day|week|month|year|dag|vecka|månad|år|päivä|viikko|kuukausi|vuosi)s?$/.test(repeated)) return today;
  if (/^(?:weekday|workday|vardag|arkipäivä)$/.test(repeated)) return [0, 1, 2].map((ahead) => addDays(today, ahead)).find((date) => ![0, 6].includes(weekdayOf(date)));
  const [, number] = repeated.match(/^(\d{1,2})(?:st|nd|rd|th|\.)?$/) ?? [];
  if (number) return Array.from({ length: 62 }, (_, ahead) => addDays(today, ahead)).find((date) => Number(date.slice(8)) === Number(number)) ?? null;
  return dayNamed(repeated.split(/,| and | och | ja /)[0], today);
}

/**
 * Todoist's filters: days ("today", "overdue", "29 Dec", "7 days", "due before: 1 Jan", "no date"), "#Project", "@label",
 * "p1", "recurring" and "search: words", put together with |, &, ! and brackets.
 * @returns a function that tells whether a task is one of them
 */
export function readFilter(query, { today, projects = [] }) {
  const parts = String(query ?? "").split(/([|&()!])/).map((part) => part.trim()).filter(Boolean);
  const wrong = () => refuse(`The search query is incorrect: ${query}`);
  const dayOf = (task) => task.due?.date?.slice(0, 10) ?? null;
  const onDay = (is) => (task) => dayOf(task) !== null && is(dayOf(task));
  const named = (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`, "i");

  function one(words = "") {
    const text = words.toLowerCase();
    const [, count] = text.match(/^(?:next )?(\d+) days?$/) ?? [];
    if (count) return onDay((day) => day >= today && day < addDays(today, Number(count)));
    if (/^(?:over ?due|od)$/.test(text)) return onDay((day) => day < today);
    if (/^no (?:due )?date$/.test(text)) return (task) => dayOf(task) === null;
    if (text === "no time") return (task) => !task.due?.date?.includes("T");
    if (text === "recurring") return (task) => Boolean(task.due?.is_recurring);
    if (/^(?:view )?all$/.test(text)) return () => true;
    const [, wanted] = text.match(/^search: ?(.+)$/) ?? [];
    if (wanted) return (task) => named(`*${wanted}*`).test(`${task.content} ${task.description}`.replace(/\s+/g, " "));
    const [, priority] = text.match(/^(?:p|priority )([1-4])$/) ?? [];
    if (priority) return (task) => task.priority === 5 - Number(priority);
    if (/^no labels?$/.test(text)) return (task) => task.labels.length === 0;
    if (text.startsWith("@")) return (task) => task.labels.some((label) => named(text.slice(1)).test(label));
    if (text.startsWith("#")) return ({ project_id: id }) => projects.some((project) => project.id === id && named(text.replace(/^#+/, "")).test(project.name));
    const [, side, when] = text.match(/^(?:(?:due|date)(?: (before|after))?: ?)?(.+)$/) ?? [];
    const date = when && dayNamed(when, today, { isPastToo: true });
    if (!date) return wrong();
    return onDay((day) => (side === "before" ? day < date : side === "after" ? day > date : day === date));
  }
  // The usual order: ! before & before |.
  const joined = (sign, next, how) => () => {
    const all = [next()];
    while (parts[0] === sign) {
      parts.shift();
      all.push(next());
    }
    return (task) => all[how]((is) => is(task));
  };
  const single = () => {
    const part = parts.shift();
    if (part === "!") {
      const is = single();
      return (task) => !is(task);
    }
    if (part !== "(") return /^[|&)]?$/.test(part ?? "") ? wrong() : one(part);
    const is = either();
    return parts.shift() === ")" ? is : wrong();
  };
  const either = joined("|", joined("&", single, "every"), "some");
  const is = either();
  return parts.length === 0 ? is : wrong();
}
