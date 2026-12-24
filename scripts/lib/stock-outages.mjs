/**
 * Sources of official releases that don't work, and when the user hears of it.
 *
 * The monitor notes how every check of every source went. Most failures pass:
 * the next checks work and catch up, so they show in the views and in no
 * message. A source that keeps failing leaves a gap the user can't see, so
 * they are told
 *
 * - once when it hasn't worked for a day,
 * - once more when that has lasted a week after the first message, with where
 *   to look themselves, as it will hardly come back by itself then,
 * - and when it works again, but only if they were sent looking for
 *   themselves, or if something can't be caught up.
 *
 * A source that works for a moment and fails again is the same outage. All
 * sources and stocks go in one message. Sources of news, forum talk and
 * report dates are never worth one.
 *
 * What the user was told is kept with the stock's alert notes, by source:
 * `{ since, at, times, endedAt }`, `at` being the last message.
 */
import { sourceProblem } from "./stock-monitor.mjs";

const HOUR_MS = 3_600_000;
const TOLD_AFTER_MS = 24 * HOUR_MS;
// Fewer checks prove little: the computer may have slept in between.
const TOLD_AFTER_CHECKS = 4;
const TOLD_AGAIN_AFTER_MS = 7 * 24 * HOUR_MS;

/**
 * One source of one stock: what is to be said now, and what is to be kept.
 * @param told what the user was told before, or null
 * @param notes the monitor's notes of the source
 * @returns `{ news, told }`, with news `began`, `lasts`, `over` or null
 */
export function outageStep(told, notes, { now }) {
  const at = now.toISOString();
  const passed = (iso) => now.getTime() - Date.parse(iso);
  if (!notes?.lastAttemptAt) return { news: null, told };

  if (notes.troubleSince) {
    // It should have been tried again and wasn't, for lack of time: the next run knows more.
    if (notes.retryAfter && passed(notes.retryAfter) >= 0) return { news: null, told };
    const isSameOutage = told && !(told.endedAt && passed(told.at) >= TOLD_AGAIN_AFTER_MS);
    if (!isSameOutage) {
      const isLong = passed(notes.troubleSince) >= TOLD_AFTER_MS && notes.troubleChecks >= TOLD_AFTER_CHECKS;
      return isLong ? { news: "began", told: { since: notes.troubleSince, at, times: 1, endedAt: null } } : { news: null, told: null };
    }
    if (told.times === 1 && passed(told.at) >= TOLD_AGAIN_AFTER_MS) return { news: "lasts", told: { ...told, at, times: 2, endedAt: null } };
    return { news: null, told: { ...told, endedAt: null } };
  }

  if (!told) return { news: null, told: null };
  if (told.endedAt) return { news: null, told: passed(told.at) >= TOLD_AGAIN_AFTER_MS ? null : told };
  return told.times > 1 || unseenSince(notes, told.since) ? { news: "over", told: null } : { news: null, told: { ...told, endedAt: at } };
}

/** The time the source's list couldn't show when it came back from an outage, or null. */
const unseenSince = (notes, since) => (notes.unseen ?? []).findLast(({ to }) => to > since) ?? null;

/**
 * What is to be said about the followed stocks' sources in this run.
 * @param groups `{ record, state, outages }` per stock: its monitor notes and what was told before
 * @returns `{ items, told }`: `items` for renderOutages, and per watch id the `outages` to keep where they changed
 */
export function outageNews(groups, sources, { now }) {
  const items = [];
  const told = new Map();
  for (const { record, state, outages } of groups) {
    if (record.status !== "watching" || record.notificationLevel === "off") continue;
    const kept = {};
    for (const source of sourcesThatMatter({ record, state }, sources)) {
      const before = outages[source.key] ?? null;
      const notes = state.sources[source.key];
      const step = outageStep(before, notes, { now });
      if (step.told) kept[source.key] = step.told;
      if (step.news) items.push({ record, source, notes, news: step.news, since: (step.told ?? before).since, unseen: step.news === "over" ? unseenSince(notes, before.since) : null });
    }
    if (JSON.stringify(kept) !== JSON.stringify(outages)) told.set(record.id, kept);
  }
  return { items, told };
}

/**
 * The sources of official releases a stock depends on. A country's list, where most companies never appear, is one only
 * if this company has appeared in it, or if no source with the company's own releases is known.
 */
function sourcesThatMatter({ record, state }, sources) {
  const read = sources.filter((source) => source.kind === "disclosures" && source.enabledFor(record.monitoring) && source.coverage(record.security).status === "available");
  const hasOwn = read.some(({ releasesOf }) => releasesOf === "company");
  const hasAppearedIn = ({ key }) => state.events.some((event) => event.sources.some((source) => source.key === key));
  return read.filter((source) => source.releasesOf !== "country" || !hasOwn || hasAppearedIn(source));
}

/** What a message about outages stands for, to be kept with it. */
export const outageRefs = (items) => items.map(({ record, source, news }) => ({ watchId: record.id, source: source.key, news }));

/** Whether a message that didn't arrive still says how things are, at least in part. */
export function outagesStand(refs, groups) {
  return refs.some(({ watchId, source, news }) => {
    const notes = groups.find(({ record }) => record.id === watchId)?.state.sources[source];
    return notes ? Boolean(notes.troubleSince) === (news !== "over") : false;
  });
}

// --- Text -----------------------------------------------------------------------------------

/** What to say, with one block for the sources that stopped working, one for those that still don't and one for those that work again. */
export function renderOutages(items, { timezone }) {
  const when = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const block = (news, { title, line, end }) => {
    const groups = Object.values(Object.groupBy(items.filter((item) => item.news === news), ({ source }) => source.key));
    if (groups.length === 0) return null;
    const lines = groups.map((group) => `${groups.length > 1 ? "- " : ""}${group[0].source.name}: ${line(group, group[0])}`);
    return [`**Stock watch: ${title(groups.length)}**`, ...lines, end?.(groups.length === 1 ? "it works" : "they work")].filter(Boolean).join("\n");
  };
  return [
    block("began", {
      title: (count) => (count === 1 ? "a source isn't working" : `${count} sources aren't working`),
      line: (group, { notes, since }) => `${notes.health === "partial" ? "only partly readable" : "not working"} since ${when(since)}, as ${problemText(notes)}. I could miss ${atRisk(group)}.`,
      end: (again) => `I keep trying, and tell you what I missed when ${again} again.`,
    }),
    block("lasts", {
      title: (count) => (count === 1 ? "a source still isn't working" : `${count} sources still aren't working`),
      line: (group, { notes, since }) => `trouble since ${when(since)}, as ${problemText(notes)}. It may not come back by itself, so look for ${atRisk(group)} yourself${pages(group)}`,
      end: (again) => `I keep trying, and won't bring this up again until ${again}.`,
    }),
    block("over", {
      title: (count) => (count === 1 ? "a source works again" : `${count} sources work again`),
      line: (group, { unseen }) =>
        unseen
          ? `its list doesn't reach back far enough, so I haven't seen what came out between ${when(unseen.from)} and ${when(unseen.to)}. Look for ${atRisk(group)} from that time yourself${pages(group)}`
          : "I've caught up with what came out while it didn't work.",
    }),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** "reports and other releases from Example AB and Other AB" */
function atRisk(group) {
  const names = group.map(({ record }) => record.security.companyName);
  return `${group[0].source.atRisk} ${new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names)}`;
}

/** Why, in words the user can do something with; the code tells a refusal from a breakdown. */
function problemText(notes) {
  const problem = sourceProblem(notes);
  if (notes.health === "partial") return problem;
  const code = /\bHTTP (\d{3})\b/.exec(problem)?.[1];
  if (!code) return `the check ends with “${problem}”`;
  const what = { 401: "it refuses my requests", 403: "it refuses my requests", 451: "it refuses my requests", 404: "the page is gone", 410: "the page is gone", 429: "it says I ask too often" }[code];
  return `${what ?? (code >= "500" ? "the site is out of order" : "it doesn't answer as it should")} (HTTP ${code})`;
}

/** Where to look: a page or, for several stocks, one each; the company's own site when no page is known. */
function pages(group) {
  const links = [...new Set(group.map(({ record, source }) => source.pageFor(record.security)))].filter(Boolean);
  if (links.length === 0) return ", for example on the company's own site.";
  return links.length === 1 ? `: ${links[0]}` : `:\n${links.join("\n")}`;
}
