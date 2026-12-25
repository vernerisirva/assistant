/**
 * Getting a weekly plan's tasks after they couldn't be created.
 *
 * An apply that failed is reported and never tried again by itself: when
 * Todoist is back, hours later, the plan may no longer fit the week. The user
 * decides, and what happens on their word depends on what they have seen:
 *
 * - `asksToCreate` says whether their reply is a plain go-ahead ("OK", "try
 *   again", "skapa de som saknas"). Anything more, like a change, a condition
 *   or a question, isn't.
 * - A plan none of whose tasks exist is planned again for the days left,
 *   around what Todoist has now (`planDaysLeft`). When that is exactly what
 *   they saw, it is created; else it is shown to them first.
 * - What a partly created week still misses (`missingTasks`) is created when
 *   that is just what they saw (`canCreateAsShown`); else it is a change to a
 *   week whose tasks exist, and proposed for approval
 *   (weekly-plan-reconcile.mjs).
 *
 * Nothing here reads or writes Todoist.
 */
import { approvalReplyText, normalizeApprovalText } from "./approval-language.mjs";
import { word } from "./plan-words.mjs";
import { evaluateExisting } from "./weekly-plan-apply.mjs";
import { weekdayList } from "./weekly-plan-dates.mjs";
import { groceryLists, taskIds } from "./weekly-plan-exact.mjs";
import { isReconcilable, reconciliationBase } from "./weekly-plan-reconcile.mjs";
import { asMade, finishApply, isAsShown, recordOutcome, versionEntry } from "./weekly-plan-store.mjs";
import { buildWeeklyPlan, classifyExistingTask, countTodoistTasks, isWeeklyPlanAcceptance, keepShownWeek, normalizeExistingTasks } from "./weekly-plan.mjs";
import { t } from "./wording.mjs";

// What a go-ahead is made of, in English, Swedish and Finnish: something to create or try again, and around it only
// politeness, a yes, or that Todoist works again. The longest wording of each comes first.
const COUNT = "(?:\\d+|two|three|four|both|två|tre|fyra|båda|kaksi|kolme|neljä|molemmat)";
const FAILED = "(?:(?:ha(?:s|ve) )?failed|(?:are|is|were|was)(?: still)? (?:missing|left)|(?:didnt|couldnt|did not|could not) (?:be |get )?(?:work|made|created|added|create|add|make(?: it)?|go through))";
const TASKS = [
  `(?:all |all of |both |both of )?(?:(?:the|those|these) )?(?:${COUNT} )?(?:missing|failed|remaining|left ?over|other|last)(?: ${COUNT})?(?: (?:ones?|tasks?|items?|things?|parts?|sessions?))?`,
  `(?:all |all of )?(?:the|those|these) (?:${COUNT} )?(?:ones?|tasks?|items?|things?|rest)(?: (?:that |which |you )?${FAILED}|(?: of (?:it|them|the (?:tasks|plan|week))))?`,
  `(?:those|everything|all) (?:that |which |you )${FAILED}`,
  `what(?:s| is| was|ever is)?(?: still)? (?:missing|left)|what ${FAILED}`,
  "(?:the |my |this )?(?:weekly |weeks )?(?:plan|tasks)|(?:it|them|those|these|that|everything)(?: all)?|all(?: of (?:it|them|those))?",
  `(?:alla )?(?:(?:de|dom|dem|det|den) )?(?:${COUNT} )?(?:saknade|misslyckade|återstående|kvarvarande|resterande)(?: ${COUNT})?(?: (?:uppgift|sak|pass)\\p{L}*)?`,
  `(?:alla )?(?:de|dom|dem|det|den|allt|uppgifterna)(?: ${COUNT})?(?: uppgifter(?:na)?)? som (?:(?:fortfarande |ännu )?(?:saknas|saknades|fattas|fattades|misslyckades|återstår|är kvar)|inte (?:gick(?: in| igenom)?|skapades|kom (?:med|in)|blev (?:skapade|av)|lades (?:in|till)|funkade|fungerade|kunde skapas))`,
  "resten(?: av (?:dem|dom|det|uppgifterna|planen))?|alla(?: uppgifter(?:na)?)?|allt(?:ihop)?|(?:dem|dom|det|den|de)(?: (?:alla|allihopa?))?|(?:uppgifterna|planen|veckoplanen|veckans uppgifter)",
  `(?:(?:ne|nuo|kaikki) )?(?:${COUNT} )?(?:puuttuv|epäonnistune)\\p{L}*(?: tehtäv\\p{L}*)?`,
  "(?:ne|se|nuo|kaikki|tehtävät|mitä|mikä)(?: tehtävät)?(?: (?:jotka|joka|mitkä|mitä|mikä))? (?:puuttu\\p{L}*|uupu\\p{L}*|jäi(?:vät)? (?:puuttumaan|luomatta|tekemättä|uupumaan|pois)|epäonnistui(?:vat)?|ei(?:vät)? (?:onnistu\\p{L}*|menny?t|menneet)(?: läpi)?)",
  "loput(?: (?:tehtävät|niistä))?|(?:ne|se|sen|nuo|niitä|sitä)(?: kaikki)?(?: tehtävät)?|kaikki(?: tehtävät)?|(?:viikon )?tehtävät|(?:viikko)?suunnitelma",
].join("|");
const AGAIN = "once (?:more|again)|one more time|again|(?:en gång till|på nytt|ännu en gång|igen)|(?:vielä kerran|toisen kerran|uudelleen|uudestaan|taas)";
const SOFTLY = "(?: (?:now|just|nu|bara|gärna|nyt|vaan|vain|vielä|heti))?";
const REQUEST = word(
  [
    `(?:try(?:ing)?|run|do)(?: to)?(?: (?:create|creating|add|adding|make|making))?(?: (?:${TASKS}))?${SOFTLY} (?:${AGAIN})|re ?try(?: (?:${TASKS}))?|(?:give it|have|take) another (?:go|try|shot)`,
    `(?:create|add|make|do)${SOFTLY} (?:${TASKS})(?: (?:${AGAIN}))?|put (?:${TASKS}) (?:(?:in(?:to)?|on) (?:my )?todoist|in|back)`,
    `(?:försöka?|pröva|prova|testa|köra?|göra?|skapa)(?: (?:med )?att (?:skapa|lägga (?:in|till)))?(?: (?:${TASKS}))?${SOFTLY} (?:${AGAIN})|(?:göra?|köra?|ta) om (?:det|dem|dom)|göra? ett nytt försök`,
    `(?:skapa|fixa|göra?)${SOFTLY} (?:${TASKS})|(?:läggs?|lägga) (?:in|till|upp)${SOFTLY} (?:${TASKS})|lägga? (?:dem|dom|det) (?:in|till)`,
    `(?:yritä|yrittää|yrittäisitkö|koita|koittaa|kokeile|kokeilla|aja|ajaa|tee|tehdä)${SOFTLY}(?: (?:${TASKS}))?${SOFTLY} (?:${AGAIN})`,
    `(?:luo|luoda|loisitko|lisää|lisätä|lisäisitkö|tee|tehdä|tekisitkö|laita|laittaa|vie|viedä)${SOFTLY} (?:${TASKS})(?: (?:${AGAIN}))?`,
  ].join("|"),
  "giu",
);
// A question asks for the tasks only as a polite request, and "will you …?" may just wonder.
const POLITE = word("(?:can|could|would) you(?: mind)?|(?:kan|kunde|skulle) du|voi(?:si)?(?:tko|t ?sä)|pystytkö|viitsi(?:si)?tkö|yrittäisitkö|loisitko|lisäisitkö|tekisitkö", "giu");
const WORKS = word(
  [
    "(?:todoist|its?|thats?|everything|internet|the (?:internet|network|wifi|connection|token|key))(?: (?:should|seems|is|has|to|be|been|now))* (?:works?|working|back|up|fixed|online|fine|sorted|renewed)(?: (?:again|now|up|online))*",
    "(?:i|ive|i have)(?: just)? (?:fixed|renewed|updated|sorted|changed|restarted)(?: (?:it|todoist|the (?:internet|network|wifi|connection|token|key|router)))?(?: now)?",
    "(?:nu )?(?:(?:borde|ska) )?(?:todoist|det|internet|nätet|uppkopplingen)?(?: (?:borde|ska|är|nu))* ?(?:funkar?|fungerar?|igång|uppe|tillbaka|fixat|löst)(?: (?:todoist|det|internet|nätet|igen|nu))*",
    "jag har(?: nu)? (?:fixat|förnyat|bytt|uppdaterat|löst|startat om)(?: (?:det|den|todoist|token|nyckeln|uppkopplingen|nätet))?",
    "(?:nyt )?(?:pitäisi )?(?:todoist|se|netti|internet|yhteys)?(?: (?:pitäisi|nyt|taas|on))* ?(?:toimii?|toimia|pelaa|pelittää|kunnossa|korjattu)(?: (?:todoist|taas|nyt|jälleen))*",
    "(?:korjasin|uusin|päivitin|vaihdoin|käynnistin)(?: (?:sen|todoistin|yhteyden|avaimen|netin))?",
  ].join("|"),
  "giu",
);
const FILLER = word(
  [
    "ok|okay|alright|all right|yes|yeah|yep|sure|please|lets|go for it|now|right now|then|so|and|just|hi|hey|hello|hilla|great|good|perfect|thanks(?: a lot)?|thank you|for me|(?:in|to) todoist|too|also|as (?:shown|planned|before|they were|it was)|no (?:problem|worries)|go ahead(?: and)?|you can|i want you to|id like you to|please do",
    "okej|ja|jo|japp|visst|absolut|gärna|nu|direkt|då|så|och|bara|hej|tack(?: så mycket| snälla)?|snälla|kunna|vilja|är du snäll|åt mig|i todoist|också|bra|toppen|som (?:de|det) (?:var|visades)|ingen fara|inga problem|du (?:kan|får)|jag vill att du",
    "okei|joo|juu|jep|kyllä|nyt|heti|sitten|vaan|vain|vielä|ja|hei|moi|kiitos|kiitti|ole (?:hyvä|kiltti)(?: ja)?|todoistiin|minulle|mulle|hyvä|selvä|haluan että",
  ].join("|"),
  "giu",
);

const MISSING = word("missing|failed|remaining|left ?over|rest|(?:sakn|fatta|misslycka)\\p{L}*|resten|återstående|kvarvarande|resterande|loput|(?:puuttu|epäonnistu|uupu)\\p{L}*");

/** Whether a go-ahead is for what couldn't be created in particular, and not just for "them" or to try again. */
export const namesMissing = (reply) => asksToCreate(reply) && MISSING.test(String(reply));

/** Whether the whole reply is a go-ahead to create the tasks that couldn't be created, and nothing else. */
export function asksToCreate(reply) {
  if (isWeeklyPlanAcceptance(reply)) return true;
  const text = String(reply ?? "");
  if (approvalReplyText(text.replace(/\?/g, " ")) === null) return false;
  let asks = false;
  for (const part of text.match(/[^.,!?\n]+[.,!?\n]*/g) ?? []) {
    const said = normalizeApprovalText(part);
    if (!said) continue;
    if (!part.includes("?") && isWeeklyPlanAcceptance(part)) {
      asks = true;
      continue;
    }
    const without = (from, pattern) => from.replace(pattern, " ").trim();
    const request = without(said, REQUEST) !== said;
    if (part.includes("?") && !(request && without(said, POLITE) !== said)) return false;
    if ([REQUEST, POLITE, WORKS, FILLER].reduce(without, said)) return false;
    asks ||= request;
  }
  return asks;
}

/**
 * The tasks an applied week should still have from today on, but doesn't:
 * they couldn't be created, by the apply or by a change since. One the user
 * removed isn't missing, nor is one whose day had a task of theirs for it.
 * Cooking that no grocery list covers, because the list or a change to it
 * failed, misses its groceries: on the day of the list that wasn't created,
 * or, when that has passed, without a day.
 *
 * @returns `[{ activity, date }]`, by day
 */
export function missingTasks(document, today) {
  if (!isReconcilable(document)) return [];
  const { plan, inputs, operations } = reconciliationBase(document);
  // A change stored before plans were kept with it can't tell.
  if (!plan) return [];
  const made = new Set(operations.map((operation) => operation.opId));
  const finished = (document.reconciliations ?? []).filter((record) => record.finishedAt && record.expected);
  const covered = new Set(finished.flatMap((record) => record.covered ?? record.leftAlone.filter((entry) => entry.reason === "covered").map((entry) => entry.opId)));
  const missing = [...taskIds(plan)]
    .filter((opId) => !made.has(opId) && !covered.has(opId))
    .map((opId) => ({ activity: opId.split(":")[0], date: opId.split(":")[1] }))
    .filter(({ date }) => date >= today);

  // Their own grocery task covers the week.
  if (!plan.shopping || inputs.existing.some((entry) => entry.activity === "shopping") || [...covered].some((opId) => opId.startsWith("shopping:"))) return missing.sort(byDate);
  const lists = groceryLists(plan, inputs);
  const listed = lists.filter((list) => made.has(list.opId));
  const uncovered = (entry) => entry.date >= today && entry.portions > listed.reduce((total, list) => total + (list.dishes[entry.mealId] ?? 0), 0);
  const unmade = lists.filter((list) => !made.has(list.opId));
  const ahead = unmade.filter((list) => list.date >= today);
  const notListed = finished.some(({ changes, outcomes }) => changes.some((change) => change.activity === "shopping" && outcomes[change.id]?.status === "failed"));
  if (ahead.length > 0) missing.push(...ahead.map(({ date }) => ({ activity: "shopping", date })));
  else if ((unmade.length > 0 || notListed) && (plan.food?.prep ?? []).some(uncovered)) missing.push({ activity: "shopping", date: null });
  return missing.sort(byDate);
}

const byDate = (a, b) => String(a.date ?? "").localeCompare(String(b.date ?? ""));

/**
 * A partly created plan whose grocery list is in Todoist after all: its add
 * failed, but got through. On the list's own day a second try sees that
 * (weekly-plan-apply.mjs). After it the list would be made again on another
 * day, so it is looked for first.
 *
 * @returns the plan with the list as created, or null
 */
export function withFoundList(document, tasks, { now }) {
  const shown = versionEntry(document, document.apply.version).plan.operations.find((operation) => operation.activity === "shopping");
  const outcome = document.apply.outcomes[shown?.opId];
  if (document.status !== "applied_with_errors" || outcome?.status !== "failed" || !(outcome.attempts > 0)) return null;
  const { kind, taskId } = evaluateExisting(asMade(shown, outcome), tasks);
  if (kind !== "exists") return null;
  const { error, ...rest } = outcome;
  return finishApply(recordOutcome(document, shown.opId, { ...rest, status: "created", taskId, recovered: true }, now), now);
}

/**
 * The user's last change to an applied week, when part of it couldn't be
 * made. The plan goes on without that part, so it isn't missing: asking for
 * the same change again proposes what is left of it.
 */
export function lastFailedChange(document) {
  const last = (document.reconciliations ?? []).findLast((record) => record.finishedAt && record.expected);
  return last?.changes.some((change) => last.outcomes[change.id]?.status === "failed") ? last : null;
}

/** This or next week's plans with tasks that couldn't be created. */
export function recoverablePlans(plans, today) {
  return plans.filter((plan) => plan.weekEnd >= today && (plan.status === "failed" || missingTasks(plan, today).length > 0));
}

/** What a new version says when it counts tasks the user had in Todoist, in English like all the plan keeps. */
export const countedText = (found) => (found === 1 ? t`Counted ${found} task already in Todoist` : t`Counted ${found} tasks already in Todoist`);

/**
 * A plan that couldn't be created, planned for the days that are left: what
 * the user saw keeps its days, around the tasks Todoist has now.
 *
 * @param tasks the open Todoist tasks, or null when they can't be read
 * @param own whether a task that is exactly one of the plan's (its add got
 *   through after all, or the user made it) is that one and not one more
 * @returns `{ inputs, plan, changes }`; `changes` says why it differs from
 *   what the user saw
 */
export function planDaysLeft(document, { tasks, own = false, today, config, food }) {
  const { inputs: was, plan: shown } = versionEntry(document, document.currentVersion);
  const isOwn = (task) => shown.operations.some((operation) => evaluateExisting(operation, [task]).kind === "exists");
  const inputs = keepShownWeek(structuredClone(was), shown);
  countTodoistTasks(inputs, tasks && own ? tasks.filter((task) => !isOwn(task)) : tasks);
  const among = (entries) => (entry) => entries.some((other) => other.date === entry.date && other.title === entry.title);
  // What the user had on a day that has come was done or missed since; it still counts.
  if (tasks) inputs.existing = [...was.existing.filter((entry) => entry.date <= today && !among(inputs.existing)(entry)), ...inputs.existing].sort(byDate);

  const passed = [...new Set(shown.operations.map((operation) => operation.date))].filter((date) => date < today).sort();
  const found = inputs.existing.filter((entry) => !among(was.existing)(entry)).length;
  const gone = was.existing.filter((entry) => !among(inputs.existing)(entry)).map((entry) => entry.title);
  const changes = [];
  if (passed.length === 1) changes.push(t`${weekdayList(passed)} has passed, so this is the plan for the days left`);
  if (passed.length > 1) changes.push(t`${weekdayList(passed)} have passed, so this is the plan for the days left`);
  if (found > 0) changes.push(countedText(found));
  if (gone.length > 0) changes.push(t`No longer in Todoist: ${gone.join(", ")}`);
  return { inputs, plan: buildWeeklyPlan(inputs, { config, food, today }), changes };
}

/**
 * Whether the missing tasks of a partly created plan can be made just as they
 * were shown: the plan and the week are as they were, each of them is still
 * to come, and the user hasn't made anything for the same activities since.
 *
 * @returns `{ asShown, own }`; `own`: the tasks of theirs that say otherwise
 */
export function canCreateAsShown(document, { missing, tasks, today }) {
  const { version, outcomes } = document.apply;
  const { inputs, plan } = versionEntry(document, version);
  const failed = plan.operations.filter((operation) => outcomes[operation.opId]?.status === "failed").map((operation) => asMade(operation, outcomes[operation.opId])).filter((operation) => operation.date >= today);
  const isFailed = ({ activity, date }) => failed.some((operation) => operation.activity === activity && operation.date === date);
  const known = new Set(Object.values(outcomes).map((outcome) => String(outcome.taskId ?? "")));
  const isOwn = (task) => failed.some((operation) => evaluateExisting(operation, [task]).kind === "exists");
  const had = (entry) => inputs.existing.some((other) => other.date === entry.date && other.title === entry.title);
  const others = tasks.filter((task) => !isOwn(task)).flatMap((task) => normalizeExistingTasks([task], document.weekStart).map((entry) => ({ ...entry, known: known.has(String(task.id)) || had(entry) })));
  const own = others.filter((entry) => failed.some((operation) => operation.activity === entry.activity && (operation.date === entry.date || (!entry.known && entry.date >= today))));
  return { asShown: isAsShown(document, version) && !(document.reconciliations?.length > 0) && missing.every(isFailed) && own.length === 0, own };
}
