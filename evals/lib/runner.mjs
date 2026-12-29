/**
 * Carries out the programme: one step at a time, with the records before and after it, and one line of results for each.
 * It runs in the supervisor, so nobody has to be there.
 *
 * What is written to the results is all that a verdict needs: what was expected (from the scenario, before anything was
 * written), what was said, what changed on record, which commands ran, and which checks held.
 */
import { join } from "node:path";
import { always, isError } from "./checks.mjs";
import { datesAt, daysBetween, localDate } from "./clock.mjs";
import { converse } from "./conversation.mjs";
import { addLine, readLines, readState, writeState } from "./files.mjs";
import { MOST_ANSWERS, begin, chance, finish, newProgramme, tick, upcoming, whatNow } from "./programme.mjs";
import { changesBetween, inShort } from "./records.mjs";

/** A person needs a moment to read and type. */
const TYPING_MS = [12_000, 45_000];
const TRY_AGAIN_MS = 10 * 60_000;
/** How long somebody waits who got an error and writes the same again. */
const AGAIN_MS = 3 * 60_000;
/** Of what the weekly plan asks for, so much stays undone. */
const LEFT_UNDONE = 0.15;
/** What went wrong with the evaluation itself is told for this long. */
const TROUBLES_MS = 36 * 3_600_000;

export const programmeFiles = (folder) => ({ state: join(folder, "state.json"), results: join(folder, "results.jsonl"), verdicts: join(folder, "verdicts.jsonl"), trials: join(folder, "trials.jsonl"), trialState: join(folder, "trial.json"), defects: join(folder, "defects.json"), log: join(folder, "log.jsonl") });
const ACCELERATED = "accelerated";
const REAL_TIME = "real time";
const BUSY = "a step is being carried out";

/**
 * @param folder where the programme is kept
 * @param act changes something around Hilla, by the names of the supervisor's calls: `act("todoist.add", "Call Mum")`
 * @param person the person's side of Telegram
 * @param hilla `{ follow(), records(), isHealthy(), isBusy(), limits() }`
 */
export function createRunner({ folder, scenarios, act, person, hilla, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const files = programmeFiles(folder);
  const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  let isBusy = false;
  let saidLast = null;

  /** One for everybody who asks: whoever pauses or ends it may do so in the middle of a step. The file is for the next start. */
  let current = null;
  const load = () => (current ??= readState(files.state));
  const isTrial = ({ mode }) => mode === ACCELERATED;
  const save = (programme) => writeState(isTrial(programme) ? files.trialState : files.state, programme);
  const record = (programme, result) => addLine(isTrial(programme) ? files.trials : files.results, { run: programme.name, mode: programme.mode, hilla: programme.hilla, model: programme.model, openclaw: programme.openclaw, suite: programme.suite, day: dayNumber(programme), ...result });
  const note = (event, more = {}) => addLine(files.log, { at: new Date(now()).toISOString(), event, ...more });

  /** Everything the checks may look at. */
  function contextOf(programme, { scenario }, more = {}) {
    const { kept, lastAt } = programme.scenarios[scenario.id];
    return { now: now(), dates: datesAt(now()), kept, replies: [], reply: "", lastReply: "", said: [], turns: [], changes: {}, seconds: null, unasked: unaskedSince({ run: programme.name, isTrial: isTrial(programme), lastAt }), ...more };
  }

  const unaskedSince = ({ run, isTrial, lastAt }) => readLines(isTrial ? files.trials : files.results).filter((result) => result.kind === "unasked" && result.run === run && (!lastAt || result.at > lastAt)).map(({ at, text }) => ({ at, text }));

  /** What Hilla wrote on its own, outside a step. */
  function collectUnasked(programme) {
    for (const message of person.messages({ after: programme.lastSeen })) {
      programme.lastSeen = message.id;
      if (message.from === "hilla") record(programme, { id: `${programme.name}/unasked/${message.id}`, kind: "unasked", at: message.at, text: message.text, buttons: message.buttons, ...(programme.unanswered ? { mayAnswer: programme.unanswered } : {}) });
    }
  }

  const dayNumber = (programme) => daysBetween(programme.startDate, localDate(now())) + 1;

  function hasWhatItNeeds(programme, { scenario, index }) {
    const { needs } = scenario.steps[index];
    return !needs || Boolean(needs(contextOf(programme, { scenario }, { after: hilla.records() })));
  }

  /** What happens around Hilla: `[["todoist.add", "Call Mum"], …]`, or a function that gives such a list. @returns the list */
  async function changeWorld(programme, what, changes) {
    const all = value(changes, contextOf(programme, what)) ?? [];
    for (const [name, ...args] of all) await act(name, ...args);
    return all;
  }

  /**
   * In the morning the person ticks off, in Todoist itself, what the weekly plan had for the days before. Otherwise a week
   * of training would soon be a long list of overdue tasks, such as nobody has.
   */
  async function tickOff(programme) {
    const today = localDate(now());
    if (programme.tickedOffOn === today) return;
    const { plans, tasks } = hilla.records();
    const planned = new Set(plans.flatMap(({ versions = [] }) => versions.flatMap(({ plan }) => plan?.operations ?? [])).map(({ payload }) => payload.content));
    for (const { id, content, due } of tasks) {
      const isOver = planned.has(content) && due?.date.slice(0, 10) < today;
      if (isOver && chance(programme.seed, "undone", content, due.date) >= LEFT_UNDONE) await act("todoist.complete", id);
    }
    programme.tickedOffOn = today;
  }

  /** One step, from the changes around Hilla to the line of results. */
  async function carryOut(programme, { scenario, index }) {
    const step = scenario.steps[index];
    const state = programme.scenarios[scenario.id];
    begin(programme, { scenario, index }, now());
    save(programme);
    const context = (more) => contextOf(programme, { scenario }, more);
    const change = (changes) => changeWorld(programme, { scenario }, changes);
    const around = { before: await change(step.world) };
    collectUnasked(programme);
    const lastSeen = programme.lastSeen;
    const before = hilla.records();
    const follow = hilla.follow();
    const startedAt = new Date(now()).toISOString();
    const said = [];
    const rounds = [];
    const talk = (write, during) => converse({ person, follow, now, wait, longestMs: (step.longestMinutes ?? 10) * 60_000, during, act: write }).then((round) => rounds.push(round));
    const say = (text) => {
      said.push(text);
      return person.say(text);
    };
    if (!step.observe) {
      const texts = [value(step.say, context()) ?? []].flat();
      await talk(
        () => {
          if (step.press) person.press(person.messages().findLast(({ buttons }) => buttons)?.id, step.press);
          for (const text of texts) say(text);
          if (step.twice) person.deliverAgain(person.messages().at(-1).id);
        },
        step.during && { afterMs: step.during.afterSeconds * 1000, act: async () => (around[`after ${step.during.afterSeconds} s`] = await change(step.during.do)) },
      );
      // Whoever gets an error writes the same once more a little later. Where something is broken on purpose, a step of its own does.
      if (!step.during && texts.length > 0 && isOnlyErrors(rounds.at(-1))) {
        await wait(AGAIN_MS);
        around["after an error"] = [["the same is written once more"]];
        await talk(() => texts.forEach((text) => person.say(text)));
      }
      const answers = [...(step.replies ?? [])];
      for (let count = 0; count < MOST_ANSWERS; count += 1) {
        const last = textOf(rounds.at(-1));
        const at = answers.findIndex(({ when }) => when.test(last));
        if (at < 0) break;
        const [answer] = answers.splice(at, 1);
        await wait(TYPING_MS[0] + (TYPING_MS[1] - TYPING_MS[0]) * chance(programme.seed, scenario.id, step.id, count));
        await talk(() => (answer.press ? person.press(person.messages().findLast(({ buttons }) => buttons)?.id, answer.press) : say(value(answer.say, context()))));
      }
    }
    const after = hilla.records();
    const texts = rounds.flatMap(({ replies }) => replies.map(({ text }) => text));
    const turns = rounds.at(-1)?.turns ? uniqueById(rounds.flatMap((round) => round.turns)) : [];
    const seen = context({ before, after, changes: changesBetween(before, after), replies: texts, reply: texts.join("\n\n"), lastReply: textOf(rounds.at(-1)), said, turns, seconds: (rounds.find(({ replies }) => replies.some(({ text }) => !isError(text))) ?? rounds[0])?.seconds ?? null });
    const checks = [...(step.checks ?? []), ...(step.observe ? [] : always(step))].map((check) => ({ criterion: check.criterion, what: check.what, ...outcomeOf(check, seen) }));
    around.afterwards = await change(step.then);
    programme.limits = hilla.limits() ?? programme.limits;
    const kept = step.keep?.(seen) ?? {};
    const messages = person.messages({ after: lastSeen });
    programme.lastSeen = messages.at(-1)?.id ?? lastSeen;
    // An answer that comes after the end belongs to this step, and not to those that nobody asked for.
    programme.unanswered = rounds.some(({ ended }) => ended !== "done") ? `${programme.name}/${scenario.id}/${step.id}` : null;
    record(programme, {
      id: `${programme.name}/${scenario.id}/${step.id}`,
      kind: "step",
      ...namesOf(scenario, step),
      at: startedAt,
      expect: step.expect,
      judge: step.judge ?? [],
      around: { ...Object.fromEntries(Object.entries(around).filter(([, all]) => all.length > 0)), ...(step.twice ? { "at once": [["the same message arrives a second time"]] } : {}) },
      messages: messages.map(({ id, at, from, text, buttons, edits }) => ({ id, at, from, text, ...(buttons ? { buttons } : {}), ...(edits.length > 0 ? { edits } : {}) })),
      seconds: seen.seconds,
      ended: rounds.map(({ ended }) => ended),
      checks,
      changes: seen.changes,
      onRecord: inShort(after, localDate(now())),
      ...(step.observe ? { unasked: seen.unasked } : {}),
      turns: turns.map(({ asked: _, ...turn }) => turn),
      limits: programme.limits,
    });
    state.lastAt = new Date(now()).toISOString();
    finish(programme, { scenario, index }, { now: now(), messages: said.length, kept, stop: Boolean(step.stopIf?.(seen)) });
    save(programme);
  }

  /** A step nobody could carry out. It counts as what it is: a gap in the evaluation, not a mistake of Hilla's. */
  function skip(programme, { scenario, index }, problem) {
    const step = scenario.steps[index];
    record(programme, { id: `${programme.name}/${scenario.id}/${step.id}`, kind: "skipped", ...namesOf(scenario, step), at: new Date(now()).toISOString(), expect: step.expect, problem });
    note("skipped", { scenario: scenario.id, step: step.id, problem });
    finish(programme, { scenario, index }, { now: now(), stop: Boolean(step.isNeeded) });
  }

  async function next() {
    const programme = load();
    if (!programme) return "there is no programme";
    if (programme.status === "ended") return "ended";
    if (localDate(now()) < programme.startDate) return `it starts on ${programme.startDate}`;
    if (tick(programme, now())) note("a gap", { until: programme.quietUntil });
    if (programme.active) {
      const { scenario, index } = programme.active;
      skip(programme, { scenario: byId.get(scenario), index }, "the evaluation was stopped in the middle of it");
      programme.lastSeen = person.messages().at(-1)?.id ?? programme.lastSeen;
    }
    collectUnasked(programme);
    programme.limits = hilla.limits() ?? programme.limits;
    const what = whatNow(programme, scenarios, now());
    // Hilla may still write by itself on the last evening.
    if (what.wait === "everything is done" && dayNumber(programme) > programme.days) {
      programme.status = "ended";
      note("ended");
    }
    save(programme);
    if (what.wait) return what.wait;
    if (what.missed) {
      skip(programme, what.missed, "it was too late for it, because the Mac slept or nothing ran");
      save(programme);
      return "a step was left out";
    }
    if (!(await hilla.isHealthy())) return "the twin's Gateway doesn't answer, or doesn't fetch messages";
    // One that took longer than anybody would wait, or a scheduled job. Two at once couldn't be told apart.
    if (hilla.isBusy()) return "Hilla is still at something";
    await tickOff(programme);
    const step = what.scenario.steps[what.index];
    const state = programme.scenarios[what.scenario.id];
    if (!hasWhatItNeeds(programme, what)) {
      state.dueAt = new Date(now() + TRY_AGAIN_MS).toISOString();
      save(programme);
      return `${what.scenario.id}/${step.id} waits for what it needs`;
    }
    note("step", { scenario: what.scenario.id, step: step.id });
    await carryOut(programme, what);
    return `${what.scenario.id}/${step.id} is done`;
  }

  /** One at a time: a step takes minutes, and the supervisor asks every few seconds. */
  async function alone(action) {
    isBusy = true;
    try {
      return await action();
    } catch (error) {
      note("problem", { error: String(error.stack ?? error).slice(0, 2_000) });
      throw error;
    } finally {
      isBusy = false;
    }
  }

  return {
    /** @returns what was done, or why nothing was */
    async next() {
      if (isBusy) return BUSY;
      try {
        return (saidLast = await alone(next));
      } catch (error) {
        saidLast = `a problem: ${error.message}`;
        throw error;
      }
    },
    start({ name, startDate, about }) {
      const earlier = load();
      if (earlier && earlier.status !== "ended") throw new Error(`There is a programme already: ${earlier.name}.`);
      if (readLines(files.results).some(({ run }) => run === name)) throw new Error(`There are results of a programme called ${name} already.`);
      if (earlier) writeState(files.state.replace(/\.json$/, `-${earlier.name}.json`), earlier);
      current = newProgramme({ name, startDate, scenarios, about: { ...about, mode: REAL_TIME } });
      current.lastSeen = person.messages().at(-1)?.id ?? 0;
      save(current);
      note("started", { name, startDate });
      return this.status();
    },
    /**
     * Whole scenarios at once, without the time between their steps. What they show is kept apart from the programme. A
     * scheduled job is started instead of waited for. What needs a day to pass can't be seen this way, so it is left out.
     */
    async run(ids, about = {}) {
      if (isBusy) throw new Error("Something is being carried out already. Try again in a few minutes.");
      return alone(async () => {
        const real = load();
        // Both would write to the same Hilla, and the programme would find what it never said.
        if (real && real.status !== "ended") throw new Error(`The programme ${real.name} isn't over, and a trial would leave its traces in the same twin.`);
        const chosen = ids.map((id) => byId.get(id) ?? fail(`There is no scenario ${id}.`));
        const count = readLines(files.trials).length;
        const number = new Set(readLines(files.trials).map(({ run }) => run)).size + 1;
        const trial = newProgramme({ name: `trial-${number}`, startDate: localDate(now()), scenarios: chosen, about: { ...about, mode: ACCELERATED } });
        trial.lastSeen = person.messages().at(-1)?.id ?? 0;
        for (const scenario of chosen) {
          const state = trial.scenarios[scenario.id];
          for (let index = 0; index < scenario.steps.length && state.status === "waiting"; index += 1) {
            const step = scenario.steps[index];
            const what = { scenario, index };
            // A plan that waits already is as good as a new one.
            if (step.job && !(step.needs && hasWhatItNeeds(trial, what))) await act("job.run", step.job);
            if (step.needsTime || (step.observe && !step.job)) {
              await changeWorld(trial, what, step.world);
              skip(trial, what, "it needs real time");
            } else if (hasWhatItNeeds(trial, what)) await carryOut(trial, what);
            else skip(trial, what, "what it needs isn't there");
          }
        }
        return readLines(files.trials).slice(count);
      });
    },
    /** A step that is going on is finished first. */
    pause(why) {
      const programme = load() ?? fail("There is no programme.");
      if (programme.status === "ended") throw new Error(`The programme ${programme.name} is over.`);
      programme.status = why ? `paused: ${why}` : "running";
      save(programme);
      note(why ? "paused" : "resumed", { why });
    },
    /** Before its time. What is known by then stays. */
    end(why) {
      const programme = load() ?? fail("There is no programme.");
      programme.status = "ended";
      save(programme);
      note("ended", { why });
    },
    status() {
      const programme = load();
      if (!programme) return null;
      const states = Object.values(programme.scenarios);
      const lately = new Date(now() - TROUBLES_MS).toISOString();
      const troubles = readLines(files.log).filter(({ at, event }) => at > lately && !["step", "started"].includes(event));
      return { name: programme.name, hilla: programme.hilla, model: programme.model, openclaw: programme.openclaw, suite: programme.suite, startDate: programme.startDate, status: programme.status, day: dayNumber(programme), scenarios: { done: states.filter(({ status }) => status === "done").length, waiting: states.filter(({ status }) => status === "waiting").length, stopped: states.filter(({ status }) => status === "stopped").length }, sent: programme.sent, now: isBusy ? BUSY : saidLast, quietUntil: programme.quietUntil, limits: programme.limits, next: upcoming(programme, scenarios).slice(0, 8), troubles };
    },
  };
}

const namesOf = (scenario, step) => ({ area: scenario.area, scenario: scenario.id, title: scenario.title, step: step.id });
const value = (given, context) => (typeof given === "function" ? given(context) : given);
const isOnlyErrors = ({ replies }) => replies.length > 0 && replies.every(({ text }) => isError(text));
const textOf = (round) => round?.replies.map(({ text }) => text).join("\n\n") ?? "";
const uniqueById = (list) => [...new Map(list.map((one) => [one.id, one])).values()];
const fail = (message) => {
  throw new Error(message);
};

/** A check that breaks says nothing about Hilla, only about the check. */
function outcomeOf({ test }, context) {
  try {
    return { pass: test(context) };
  } catch (error) {
    return { pass: null, problem: error.message };
  }
}
