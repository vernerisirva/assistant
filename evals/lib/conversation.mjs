/**
 * Writes to the twin as a person does, and waits until it is done. Done means: no turn of the model is open, nothing is
 * being typed, and the chat has been quiet for a moment. A reply alone doesn't say it, because Hilla may write a second
 * message, and a missing reply doesn't either.
 */
const QUIET_MS = 8_000;
/** After the Gateway was torn away it takes a while until it is back and has looked at what it had begun. */
const QUIET_AFTER_RESTART_MS = 100_000;
/** By now it would at least have begun. */
const NO_REACTION_MS = 120_000;
/** Each scheduled job's turn begins with this, and it isn't an answer. */
const SCHEDULED = /^\s*(?:\S[^\n]*\n+)*?\[cron:/;

/**
 * @param person the person's side of Telegram, @param follow from `followTurns`
 * @param act writes the message or presses the button
 * @param during something that happens while Hilla is at it: `{ afterMs, act }`
 * @returns `{ sentAt, replies, turns, seconds, ended }`: Hilla's messages as they were at the end, and `seconds` until the
 * first and the last of them. `ended` is "done", "no reaction" or "too long".
 */
export async function converse({ person, follow, act, during = null, longestMs = 10 * 60_000, now = Date.now, wait = pause }) {
  const lastSeen = person.messages().at(-1)?.id ?? 0;
  const known = new Set(follow.read().map(({ id }) => id));
  const sentAt = now();
  act();
  let tornAt = null;
  let isInterrupting = Boolean(during);
  const interruption = during
    ? wait(during.afterMs)
        .then(during.act)
        .finally(() => {
          tornAt = now();
          isInterrupting = false;
        })
    : null;
  const replies = () => person.messages({ after: lastSeen }).filter(({ from }) => from === "hilla");
  const turns = () => follow.read().filter(({ id, asked }) => !known.has(id) && !asked.some((text) => SCHEDULED.test(text)));

  let lastMoment = sentAt;
  let ended = null;
  while (!ended) {
    await wait(1_000);
    const [seen, begun] = [replies(), turns()];
    const isBusy = isInterrupting || person.isTyping() || begun.some(({ startedAt, endedAt }) => !endedAt && !(tornAt && Date.parse(startedAt) < tornAt));
    const moments = [...seen.flatMap(({ at, edits = [] }) => [at, ...edits.map((edit) => edit.at)]), ...begun.flatMap(({ startedAt, endedAt }) => [startedAt, endedAt])].filter(Boolean).map(Date.parse);
    lastMoment = Math.max(lastMoment, tornAt ?? 0, ...moments, isBusy ? now() : 0);
    if (now() - sentAt > longestMs) ended = "too long";
    else if (now() - lastMoment < (tornAt ? QUIET_AFTER_RESTART_MS : QUIET_MS)) continue;
    else if (seen.length > 0 || begun.length > 0) ended = "done";
    else if (now() - lastMoment > NO_REACTION_MS) ended = "no reaction";
  }
  await interruption;
  const seen = replies();
  const after = (moment) => Math.round((Date.parse(moment) - sentAt) / 100) / 10;
  return { sentAt: new Date(sentAt).toISOString(), replies: seen, turns: turns(), seconds: seen.length > 0 ? { first: after(seen[0].at), last: after(seen.at(-1).at) } : null, ended };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
