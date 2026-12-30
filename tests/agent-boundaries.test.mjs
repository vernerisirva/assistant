import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../scripts/lib/capabilities.mjs";
import { isFood, namesOfIngredient } from "../scripts/lib/food-words.mjs";
import { nameOf } from "../scripts/lib/memory-names.mjs";
import { memoryCategories } from "../scripts/lib/memory.mjs";

const agents = JSON.parse(readFileSync("config/agents.json", "utf8"));
const approvalFieldPhrases = [
  "agent",
  "action",
  "target",
  "expected effect",
  "risk",
  "approval options",
];
/** The files of the repository that say how Hilla is set up now. The old build plans are history. */
const sources = () =>
  ["agents", "config", "docs", "scripts"]
    .flatMap((folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && /\.(?:md|mjs|json)$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith("docs/codex/superpowers/"))
    .concat("AGENTS.md", "README.md", "package.json", ".env.example");

describe("agent configuration", () => {
  it("has one agent, and orders for no other", () => {
    assert.deepEqual(agents.map((agent) => agent.id), ["personal"]);
    assert.deepEqual(readdirSync("agents", { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name), ["personal"]);
  });

  it("points to no agent, workspace or model that isn't there", () => {
    const ids = agents.map((agent) => agent.id);
    const models = [...agents.map((agent) => agent.modelEnv), "ROUTINE_MODEL"];
    const seen = new Set();
    for (const path of sources()) {
      const text = readFileSync(path, "utf8");
      for (const [mention, id] of text.matchAll(/(?<![\w.])(?:\.openclaw\/|\.\.\/)*(?:agents\/|workspace-)([a-z]+)\b/g)) {
        assert.ok(ids.includes(id), `${path}: ${mention}`);
        seen.add(id);
      }
      for (const [name] of text.matchAll(/\b[A-Z]+_MODEL\b/g)) assert.ok(models.includes(name), `${path}: ${name}`);
      // In the contract watch, "the research agent" is the turn that looks for offers.
      const named = path.includes("contract") ? [] : text.matchAll(/\b(admin|health|research|personal) agents?\b/gi);
      for (const [mention, id] of named) assert.ok(ids.includes(id.toLowerCase()), `${path}: ${mention}`);
    }
    assert.deepEqual([...seen], ids);

    const scheduled = [];
    JSON.parse(readFileSync("config/schedules.json", "utf8"), (key, value) => (key === "agent" && scheduled.push(value), value));
    assert.ok(scheduled.length > 5);
    assert.deepEqual([...new Set(scheduled)], ids, "each scheduled job");
  });

  it("uses the personal agent as the only default", () => {
    const defaultAgents = agents.filter((agent) => agent.default === true);

    assert.equal(defaultAgents.length, 1);
    assert.equal(defaultAgents[0].id, "personal");
  });

  it("ships no unresolved conflict markers in any agent prompt", () => {
    // A rebase once committed markers into a prompt and every other assertion
    // still passed, because they only check that phrases are present. The
    // markers would have gone to the model as part of its standing orders.
    // SOUL.md reaches the workspace too, so every Markdown prompt file counts.
    const checked = [];
    for (const agent of agents) {
      if (!existsSync(agent.promptDir)) continue;

      for (const file of readdirSync(agent.promptDir).filter((name) => name.endsWith(".md"))) {
        const path = `${agent.promptDir}/${file}`;
        checked.push(path);

        for (const line of readFileSync(path, "utf8").split("\n")) {
          assert.ok(
            !/^(<{7} |={7}$|>{7} )/.test(line),
            `${path} still contains a conflict marker: ${line}`,
          );
        }
      }
    }

    assert.ok(checked.includes("agents/personal/AGENTS.md"));
    assert.ok(checked.includes("agents/personal/SOUL.md"));
  });

  it("fits each agent's standing orders in the Codex project-doc budget", () => {
    // Codex reads at most 32 KiB of AGENTS.md files (project_doc_max_bytes). What
    // comes after is cut without an error, and the tail of the personal prompt is
    // Confirm-before-action. A fifth stays free, so that a new rule never has to
    // push out an old one: detail for one kind of request goes to a skill or a
    // guide that is read when it is needed. This repository's guide doesn't reach
    // the agents (project_root_markers in render-openclaw-config.mjs), but it still
    // counts here, in case another version of Codex reads it again.
    const budget = 0.8 * 32 * 1024;
    const repoGuideBytes = readFileSync("AGENTS.md").length;

    for (const agent of agents) {
      const path = `${agent.promptDir}/AGENTS.md`;
      const promptBytes = readFileSync(path).length;

      assert.ok(
        repoGuideBytes + promptBytes <= budget,
        `${path} (${promptBytes} bytes) and AGENTS.md (${repoGuideBytes} bytes) are over the ${Math.floor(budget)} bytes that leave a fifth of the Codex project-doc budget free`,
      );
    }
  });

  it("gives each agent a workspace and agent directory", () => {
    for (const agent of agents) {
      assert.match(agent.workspace, new RegExp(`workspace-${agent.id}$`));
      assert.match(agent.agentDir, new RegExp(`agents/${agent.id}/agent$`));
      assert.equal(existsSync(`${agent.promptDir}/AGENTS.md`), true);
    }
  });

  it("keeps side effects approval-gated in every agent prompt", () => {
    for (const agent of agents) {
      const prompt = readFileSync(`${agent.promptDir}/AGENTS.md`, "utf8");
      assert.match(prompt, /Confirm-before-action/);
      assert.match(prompt, /Telegram approval/);

      for (const phrase of approvalFieldPhrases) {
        assert.match(prompt.toLowerCase(), new RegExp(phrase));
      }
    }
  });

  it("defines a clear contract in every agent prompt", () => {
    for (const agent of agents) {
      const prompt = readFileSync(`${agent.promptDir}/AGENTS.md`, "utf8");

      assert.match(prompt, /Agent contract:/);
      assert.match(prompt, /Purpose:/);
      assert.match(prompt, /Primary responsibilities:/);
      assert.match(prompt, /Allowed read-only actions:/);
      assert.match(prompt, /Actions requiring explicit Telegram approval:/);
      assert.match(prompt, /Hard stop points:/);
    }
  });

  it("has the personal agent do the work itself: OpenClaw lets it reach no other agent, and what a copy of it reports can take the answer's place", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");
    const section = prompt.split("\nDoing the work:\n")[1].split("\n\n")[0];

    assert.match(section, /Never hand a question to another agent or to a copy of yourself/);
    assert.doesNotMatch(prompt, /Use the \w+ agent|[Rr]oute work|[Rr]outing|specialist/);
    assert.doesNotMatch(readFileSync("agents/personal/SOUL.md", "utf8"), /specialist/);
  });

  it("has each of its skills named in its orders, and orders that name no other", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");
    const named = [...prompt.matchAll(/first read the `([a-z-]+)` skill and follow it/g)].map(([, name]) => name);

    assert.deepEqual(named.sort(), readdirSync("agents/personal/skills", { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort());
  });

  it("has the personal agent look at what is saved before it suggests something personal, and stay out of what a professional should judge", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");
    const section = prompt.split("\nDoing the work:\n")[1].split("\n\n")[0];

    assert.match(section, /Before you suggest, plan or judge anything personal, such as food, training, golf, shopping, travel or their day, run `npm run --silent memory -- list`/);
    // Not again and again, and not where a helper does it.
    assert.match(section, /unless it is already in this conversation or the weekly plan answers, which goes by it itself/);
    assert.match(section, /mention it only where it explains your answer/);
    assert.match(section, /Don't diagnose, and suggest no extreme diet\. With an injury, a medicine, an illness or an eating disorder, point to a professional\./);
    assert.ok(Buffer.byteLength(section) < 1100, `the section is ${Buffer.byteLength(section)} bytes`);
  });

  it("teaches one Todoist task-writing convention", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");

    assert.match(prompt, /Todoist task writing/);
    assert.match(prompt, /--task-json-stdin/);
    assert.match(prompt, /quoted heredoc/i);
    assert.match(prompt, /real line break/i);
    assert.match(prompt, /one short actionable line/i);
    assert.match(prompt, /Keep due dates and URLs out of the title/);
    assert.match(prompt, /Markdown links/);
    assert.match(prompt, /user's own language and wording/);
    assert.match(prompt, /Call dad/);
    assert.match(prompt, /Do not invent goals, sections, or checklist items/);
  });

  it("teaches how to handle a Todoist duplicate result", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");

    // Nothing was created, and the agent has to say so, with the task that is there.
    assert.match(prompt, /a duplicate or an uncertain match, nothing was created\. Say so in a sentence, name the existing task when there is one/);
    // The create is never retried to force it through, and the matching task is never changed instead.
    assert.match(prompt, /Do not retry the create, and do not change the task that matched/);
    // A second copy is raised with the user, and the guard's real limit is
    // stated rather than promising a create that would be refused again.
    assert.match(prompt, /ask whether they want a second copy/);
    assert.match(prompt, /identical open title is still refused: say so and offer a title that tells the two apart/);
  });

  it("lets the Todoist helper ask, once, before a delete or reopen", () => {
    assert.match(readFileSync("agents/personal/AGENTS.md", "utf8"), /Just run a Todoist delete or reopen: the first run only returns what to ask\./);
  });

  it("teaches the personal agent to manage explicit memory safely", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");

    assert.match(prompt, /Memory/);
    assert.match(prompt, /npm run memory/);
    assert.match(prompt, /What do you remember about me\?/);
    assert.match(prompt, /Forget/);
    assert.match(prompt, /sensitive memory requires Telegram approval/i);
    // The user's words reach the helper through a quoted heredoc. The assistant judges how sensitive they are, and the helper checks.
    assert.match(prompt, /to `npm run memory -- remember --json-stdin` in a quoted heredoc/);
    assert.match(prompt, /"sensitivity":"low\|sensitive"/);
    assert.match(prompt, /Any hint of health, money, feelings or anything private is `sensitive`/);
    assert.match(prompt, /The helper checks too and returns what to show and how to pass on the yes; store it nowhere else/);
    // A memory that holds only for a while says until when; only a review of memory shows sensitive ones, and those that are over.
    assert.match(prompt, /Something temporary also gets `"until":"YYYY-MM-DD"`, its last day, and something that starts later `"from"`, its first/);
    // The newest word counts, and a doubt that matters goes to the user.
    assert.match(prompt, /What the user says now comes before what is saved\. A change of mind takes the older memory's place: .* you say which no longer hold \(`replaces`\)\. Ask only when you can't tell and it matters/);
    assert.match(prompt, /`npm run memory -- list --all` when the user asks "What do you remember about me\?" or to review memory, else plain `list`/);
    assert.doesNotMatch(prompt, /--approved/);
  });

  it("teaches the personal agent to capture explicit local feedback without memory creep", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");

    assert.match(prompt, /Feedback capture/);
    assert.match(prompt, /npm run feedback -- add/);
    assert.match(prompt, /only the explicit feedback text/i);
    assert.match(prompt, /do not attach.*conversation context/i);
    assert.match(prompt, /do not write feedback to memory/i);
    assert.match(prompt, /Sensitive feedback.*rephrase/i);
    assert.match(prompt, /never send feedback externally/i);
  });

  it("teaches the personal agent the weekly plan workflow and its narrow authorization", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");
    const section = prompt.slice(prompt.indexOf("Weekly plan:"), prompt.indexOf("Status and automatic messages:"));

    assert.match(section, /stored plan is the authority, not the chat history/);
    assert.match(section, /scheduled job sends next week's complete food, shopping, gym, stretching and golf plan, with labelled defaults for what the user hasn't said; replies refine it, silence lets it apply/);
    assert.match(section, /first run `npm run --silent weekly-plan -- guide` and follow it; it starts with the plan's status/);
    assert.match(section, /golf days, holes or focus such as `18 holes Wednesday` or `focus on putting`/);
    assert.match(section, /revise --expect-version N --changes-json-stdin/);
    assert.match(section, /restarts the 12-hour review window and never touches Todoist/);
    assert.match(section, /accept --version N --reply-stdin` with their exact reply/);
    assert.match(section, /cancel --reply-stdin/);
    assert.match(section, /`ok but no salmon` is a change/);
    assert.match(section, /a `yes` that answers another prompt are not acceptance/);
    assert.match(section, /weekly-plan -- cancel/);
    assert.match(section, /A cancelled plan never applies/);
    assert.match(section, /exactly the stored Todoist tasks of that shown version/);
    assert.match(section, /never deletes, completes, moves or edits existing tasks/);
    assert.match(section, /never writes Calendar, Gmail or memory, books, buys, or submits forms/);
    assert.match(section, /Never create weekly-plan tasks yourself with the Todoist helper/);
    assert.match(section, /never rebuild the plan at apply time/);
    // The golf boundary is in the standing orders themselves, not only in the guide.
    assert.match(
      section,
      /Golf answers and changes carry the user's exact words\. Never fill in playing days, holes, competitions, lessons, focus areas or practice time from memory or habit; unsaid ones stay the planner's defaults, said ones override them\. Plan practice, never swing mechanics\./,
    );
    // A default is not a rule, and a change is recorded before anything is asked.
    assert.doesNotMatch(prompt, /never seven|rest day/i);
    assert.match(section, /where N is the version the user saw, before asking about the change, and reply with the returned `telegramText` exactly/);
    assert.match(section, /Send every weekly-plan `telegramText` word for word, never shortened or reworded: the shown plan is what applies/);
    assert.ok(Buffer.byteLength(section) < 2700, `weekly plan section is ${Buffer.byteLength(section)} bytes`);
    for (const detail of ["addRounds", "same-as-last-week", '"golf":', "changes-json-stdin <<"]) {
      assert.ok(!prompt.includes(detail), `${detail} belongs in the weekly-plan guide`);
    }
  });

  it("teaches the weekly plan's food rules in the guide: one recipe per dish, converted units, no top-ups", () => {
    const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8");
    const food = JSON.parse(readFileSync("config/food-planning.json", "utf8"));

    assert.match(guide, /`Add pasta` → `\{"addMeals":\["turkey-pasta"\]\}` \(the dish gets its own meal-prep session/);
    assert.match(guide, /`Swap the salmon for chili` → `\{"removeMeals":\["salmon-potatoes-veg"\],"addMeals":\["beef-chili-rice"\]\}`/);
    assert.match(guide, /`Make 4 portions of the chili` → `\{"mealPortions":\{"beef-chili-rice":4\}\}`/);
    assert.match(guide, /`Recipes in Finnish` → `\{"recipeLanguage":"fi"\}`/);
    assert.match(guide, /Never add a dish, snack, backup meal or grocery the user did not ask for: there are no top-ups\./);
    assert.match(guide, /Keep the source's own amounts and units in `amount` and `unit` \(lb, oz, cups, tbsp, tsp, °F\): the planner converts them, cups to dl and never to grams\. Never convert, round or invent an amount yourself\./);
    assert.match(guide, /If the result is `clarify`, nothing was stored: ask the user its `telegramText`\. Never fill in a missing amount, unit or step/);
    for (const [, id] of guide.matchAll(/"((?:chicken|salmon|beef|turkey)-[a-z-]+)"/g)) {
      assert.ok(food.weeklyMealPlan.meals.some((meal) => meal.id === id), `${id} is not a recipe id`);
    }
  });

  it("keeps the weekly plan's detail in a guide that stays subordinate to the standing orders", () => {
    const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8");

    assert.match(guide, /It adds detail to the personal agent's standing orders and never overrides them: the approval, memory, and coaching rules there still apply, and the standing authorization stays exactly as narrow as they say/);
    assert.match(guide, /`Gym 3 times` → `\{"targets":\{"gym":3\}\}`/);
    assert.match(guide, /`Move Friday gym to Sunday` → `\{"moves":\[\{"activity":"gym","from":"friday","to":"sunday"\}\]\}`/);
    assert.match(guide, /`Don't use salmon` → `\{"excludeIngredients":\["salmon"\]\}`/);
    assert.match(guide, /`Allow salmon` → `\{"allowIngredients":\["salmon"\]\}`/);
    assert.match(guide, /`No meat, but chicken is fine` → `\{"excludeIngredients":\["meat"\],"allowIngredients":\["chicken"\]\}`/);
    assert.match(guide, /`Gym every day` uses the days they usually avoid too/);
    assert.match(guide, /npm run --silent weekly-plan -- revise --expect-version 1 --changes-json-stdin <<'JSON'\n\{"golf": \{"replyText": /);
    assert.match(guide, /Never fill a gap\. Playing days, holes, competitions, lessons, focus areas, technical priorities and time limits come only from what the user said in this conversation, never from memory, earlier weeks or habit; whatever they haven't said stays the planner's labelled default/);
    // Answers are optional: the plan is complete without them, and silence lets the shown version apply.
    assert.match(guide, /Golf answers are not needed: without them every golf day is practice \(never an invented round\) and the focus is a balanced mix for competitive play, both labelled as defaults/);
    assert.match(guide, /Sending it starts the 12-hour review window\. If the user doesn't reply, the deterministic apply check creates exactly the shown version's Todoist tasks/);
    assert.match(guide, /Use what a partial answer gives and nothing more\. `Playing Wednesday and Saturday` sets the playing days and keeps the default focus/);
    assert.match(guide, /Never ask again for what the user left out/);
    // Focus areas become task titles: base forms, with the user's own form as the fallback.
    assert.match(guide, /Each area becomes a task title, so write it as a short label in its base form, never with the case ending it has in the sentence: `Keskity wedgeihin ja puttaamiseen` → `\["Wedget", "Puttaus"\]`/);
    assert.match(guide, /If the command refuses a base form as not in the user's words, use the word as they wrote it\./);
    assert.match(guide, /a change with a part you can't map: still `revise`, with what is clear and your one question as `"ask"` \(below\)\. A missing preference is not unclear/);
    // The user's choices beat the planner's defaults; a change holds the shown version before anything is asked.
    assert.match(guide, /The user's choices beat the planner's defaults\. Six golf days with one rest day, two gym sessions, which days things land on: all defaults, never rules\./);
    assert.match(guide, /refuse only a real conflict/);
    assert.match(guide, /run first, before you ask anything about the change\. It holds the shown version at once, so that version can't apply while the change is worked out or asked about/);
    assert.match(guide, /Never ask about a change before running `revise`, and never refuse what the user asks for because it differs from a default\./);
    assert.doesNotMatch(guide, /never seven/i);
    for (const phrase of ["`I don't need a rest day`", "`Ingen vilodag`", "`Golfia joka päivä`", "`En tarvitse lepopäivää`", "`Golf every day`", "`Seven golf days`"]) {
      assert.ok(guide.includes(phrase), phrase);
    }
    // However they put it, and the days they leave out.
    for (const phrase of ["`Every single day`", "`Varenda dag`", "`Joka ikinen päivä`", "`Every day except Sunday`", "`Golf only on weekdays`"]) assert.ok(guide.includes(phrase), phrase);
    assert.match(guide, /`Every day, but I can't on Friday` → `"activeDays": 7, "unavailableDays": \["friday"\]`/);
    // Skipping a day, skipping one session and moving one are three different requests, and being away is the first.
    assert.match(guide, /- Skipping And Moving: change what they mean and nothing wider or narrower\./);
    assert.match(guide, /`I'm away Wednesday to Friday`, `Jag är bortrest onsdag till fredag` or `Olen matkoilla keskiviikosta perjantaihin` → `\{"skipDays":\["wednesday","thursday","friday"\]\}`, also inside a golf answer or another change\. Nothing is planned there, golf included\./);
    assert.match(guide, /Away or travelling is the whole day, never only its golf: `skipDays`/);
    assert.doesNotMatch(guide, /`unavailableDays`[^.]*(?:travel|trip|away)/i);
    assert.match(guide, /`Skip Friday except the gym`, `Only gym on Friday` → `\{"skipDays":\[\{"day":"friday","except":\["gym"\]\}\]\}`/);
    assert.match(guide, /`Skip Thursday's gym`, `Jätä torstain sali väliin` → `\{"skip":\[\{"activity":"gym","day":"thursday"\}\]\}`, golf as `golf\.skip`\. The rest of the day stays, and no other day gets it\./);
    assert.match(guide, /`Gym on Friday too`, `Thursday's gym after all` → `\{"add":\[\{"activity":"gym","day":"friday"\}\]\}`/);
    assert.match(guide, /`Friday works after all` → `\{"unskipDays":\["friday"\]\}`/);
    assert.match(guide, /`Skip Friday` on its own is the whole day, or the one activity you were just talking about\. Don't ask which: the reply shows it\./);
    assert.match(guide, /Never ask them to pick a rest day they didn't ask for\./);
    assert.match(guide, /A round they only might play \(`Maybe 9 holes on Friday`, `kanske`, `ehkä`\) is `"tentative": true`: it is never planned as a round/);
    assert.match(guide, /`practiceDays`: the days they name for practice/);
    assert.match(guide, /`Gym on Tuesday and Thursday` → `\{"activityDays":\{"gym":\["tuesday","thursday"\]\}\}`/);
    // An open change: the answer, keep, or the rest; an OK is not acceptance.
    assert.match(guide, /If `revise` returns `clarify` with `held: true`, the change isn't finished and the shown version is on hold/);
    assert.match(guide, /`Keep the plan` \(`Behåll planen`, `Pidä suunnitelma`\) or `Forget the change`: `npm run --silent weekly-plan -- keep --version N`/);
    assert.match(guide, /An `OK` now answers your question, so `accept` refuses it\. After `keep`, an OK applies the shown version\./);
    assert.match(guide, /If `revise` reports an error, the change is still open and the plan stays on hold/);
    // After a plan was applied: honest, reuse what fits, one approval for the whole proposal, no new authorization.
    assert.match(guide, /## After A Plan Was Applied\n\n- A change or golf answer after the plan was applied cannot go through `revise`: its tasks already exist, and nothing is undone\./);
    assert.match(guide, /with the same change JSON `revise` takes, holding only what the user asked for/);
    assert.match(guide, /It makes that change and what the change itself needs, such as groceries for a new dish, and doesn't plan the rest of the week again: moving a gym session moves one task, and its stretching when that goes with the gym\./);
    assert.match(guide, /It keeps every task that already fits, proposes exactly what to add, change \(title, details or date\) or remove, adds nothing for an activity that day already has, and leaves days that have passed and tasks the user changed, completed, made themselves, or removed \(unless the change names that day or changes that task\) as they are, saying so\. It changes nothing in Todoist\./);
    assert.match(guide, /A session missed on a day that has passed can still move: `I missed Monday's gym, I'll do it Friday` → `\{"moves":\[\{"activity":"gym","from":"monday","to":"friday"\}\]\}`/);
    // Planning the rest of the week again is the user's request, in their words, and never the agent's idea.
    assert.match(guide, /Only when the user asks for the rest of the week to be planned again \(`Re-plan the rest of the week`, `Planera om resten av veckan`, `Suunnittele loppuviikko uusiksi`\), add `"replan": "EXACT USER WORDS"` to that JSON/);
    assert.match(guide, /What is done, what the user changed and the days they chose stay\./);
    assert.match(guide, /Never add `replan` on your own/);
    assert.match(guide, /Only an explicit approval of that proposal \(`Approve`, `OK`, `Joo, näyttää hyvältä`\) carries it out: `npm run --silent weekly-plan -- reconcile-apply --plan-id ID --proposal-id rN --reply-stdin` with the ids `reconcile` returned and their exact reply/);
    assert.match(guide, /Pass a `No` on the same way: it closes the proposal, so it stops waiting\. Anything else changes nothing and leaves it open/);
    assert.match(guide, /If Todoist changed in between, it changes nothing and says so/);
    // An answer finds its proposal in a chat that never showed it, such as after the nightly reset.
    assert.match(guide, /Status says a change to an applied plan waits for approval, or was cut off \(`openChanges`\).*An answer to it goes through `reconcile-apply` with its `planId` and `proposalId`, also in a chat that never showed it/);
    assert.match(guide, /This is the normal Todoist approval, not this routine's standing authorization: never edit, move or delete the plan's tasks any other way\./);
    assert.match(guide, /Failed changes are reported, never retried on their own: when the user asks for them, run `reconcile` with that same change again, which proposes what is left of it\./);
    // What couldn't be created comes only on the user's word, as they were shown it, or after they have seen what would be.
    assert.match(guide, /## When Something Went Wrong\n\n- Nothing that failed is tried again before the user asks for it, and you never do it on your own\./);
    assert.match(guide, /Then run `npm run --silent weekly-plan -- accept --version N --reply-stdin` with the version `status` gives and their exact reply, and reply with `telegramText` exactly\./);
    assert.match(guide, /An `OK` to something else, a question \(`What is missing\?`\) or a go-ahead with more in it \(`but not the gym`, `on Friday`\) isn't one\./);
    assert.match(guide, /`accept` creates it exactly as shown while that still fits the days left and what Todoist has\. Else it returns a new version of the plan for the days left: nothing is created before their OK to that one, or the end of its window\./);
    assert.match(guide, /`accept` creates just those, as they were shown\. If the week has changed since, it returns a proposal \(`status` is `proposed`\) that goes through `reconcile-apply` like any other\./);
    // The everyday replies to a pending plan, each with where it goes.
    for (const reply of ["Gym three days instead", "Play 18 holes Saturday", "No salmon", "Make recipes in Finnish", "Move the rest day to Friday", "Looks good", "Skip this week"]) {
      assert.ok(guide.includes(`\`${reply}\``), reply);
    }
    assert.match(guide, /Never add mechanics or a diagnosis/);
    assert.match(guide, /It only reads them\. Remembering anything, such as a normal golf week, follows the memory rules: only on the user's explicit request/);
    assert.match(guide, /No weather, no golf statistics, no bookings, and no scheduled or post-round messages/);
    assert.match(guide, /Never create weekly-plan tasks yourself with the Todoist helper, never rebuild the plan at apply time, and never answer the golf questions for the user/);
    // The natural revisions the golf week supports, each with its mapping.
    for (const request of [
      "Move wedges to Thursday",
      "Tuesday needs to be the rest day",
      "I'm also playing Friday",
      "Saturday is now a competition",
      "Putting should be the main focus",
      "I only have 30 minutes Monday",
      "No range sessions this week",
      "Make Sunday the rest day",
    ]) {
      assert.ok(guide.includes(`\`${request}\``), request);
    }
  });

  it("asks before a dish with wine or beer in it is planned", () => {
    const guide = readFileSync("agents/personal/guides/weekly-plan.md", "utf8");
    assert.match(guide, /- A recipe with wine, beer or spirits in it, also one the user sends: ask whether such dishes are fine for them before it goes in, unless they or a memory have said so\./);
    const { weeklyMealPlan } = JSON.parse(readFileSync("config/food-planning.json", "utf8"));
    for (const meal of weeklyMealPlan.meals) assert.deepEqual(meal.ingredients.filter((ingredient) => isFood("alcohol", namesOfIngredient(ingredient))), [], `${meal.id} is planned without asking`);
  });

  it("writes to the user in their own language, whatever a helper's is", () => {
    const { promptDir } = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${promptDir}/AGENTS.md`, "utf8");
    const section = prompt.slice(prompt.indexOf("Language:"), prompt.indexOf("Todoist task writing:"));

    assert.match(section, /in the language of their latest message, English, Swedish or Finnish, unless they asked for another/);
    assert.match(section, /questions, approval prompts, errors and status as much as for answers/);
    assert.match(section, /goes to memory as `tone\/message-language`/);
    assert.match(section, /all of it, in its order, with the same names, amounts, dates, links, commands and quotes from sources/);
    assert.match(section, /`Word for word`, `exactly` and `unchanged` then mean that nothing else is added, left out or reworded/);
    assert.ok(Buffer.byteLength(section) < 700, `language section is ${Buffer.byteLength(section)} bytes`);
    assert.deepEqual(nameOf({ category: "tone", key: "message-language" }), { category: "tone", key: "message-language" });
  });

  it("makes every workout, mobility session and recipe Hilla plans specific, localized and free of top-ups", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");

    assert.match(prompt, /A workout or mobility session names every exercise with sets × reps or hold time, rest, side and total minutes, never just `stretch 15 minutes`; a plain reminder stays plain\./);
    assert.match(prompt, /Give the load as reps in reserve, never as an invented weight, and keep legs light the day before golf\./);
    assert.match(prompt, /A recipe is in Swedish \(Finnish if asked\) whatever the source's language, with portions, every amount in g, dl, msk, tsk, st or °C \(convert cups to dl, never to g, oz and lb to g, and °F to °C; ask when an amount is missing or can't be converted\) and numbered steps\./);
    assert.match(prompt, /A grocery list holds only what planned dishes need, each item once with its total and by store section, plus items the user names, never top-ups, backup food or alcoholic drinks\./);
  });

  it("teaches the personal agent to run memory-aware daily routines", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");

    assert.match(prompt, /Routine/);
    assert.match(prompt, /npm run routine/);
    assert.match(prompt, /morning-brief/);
    assert.match(prompt, /evening-review/);
    assert.match(prompt, /weekly-review/);
    assert.match(prompt, /ask before storing inferred memories/i);

    // The one routine line still names every configured routine.
    const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
    const line = prompt.split("\n").find((entry) => entry.startsWith("- For a briefing, run `npm run routine -- ROUTINE_ID`"));
    assert.ok(line, "missing the routine line");
    for (const routine of [...schedules.daily, schedules.weekly]) assert.ok(line.includes(`\`${routine.id}\``), routine.id);
    assert.match(line, /use its output as a Telegram briefing template, gathering live calendar, Gmail, Todoist, health, and memory context as needed/);
  });

  it("tells every agent never to look up a credential, and what to run instead", () => {
    // Searching the environment or the config for the name of a missing token prints its value.
    for (const agent of agents) {
      const files = ["AGENTS.md", "SOUL.md"].map((name) => `${agent.promptDir}/${name}`).filter((path) => existsSync(path));
      const prompt = files.map((path) => readFileSync(path, "utf8")).join("\n");
      assert.match(prompt, /never print, quote or look up a password, key or token\./i, agent.id);
      assert.match(prompt, /Do not read `\.env` or `\.openclaw\/openclaw\.json`, and do not run `env` or `printenv`, not even to see whether a name is set/, agent.id);
      assert.match(prompt, /When a helper says one is missing or refused, run `npm run doctor`/, agent.id);
    }
  });

  it("keeps what the user wants remembered in memory and playbooks, whatever OpenClaw suggests", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const soul = readFileSync(`${personalAgent.promptDir}/SOUL.md`, "utf8");

    assert.match(soul, /note that it detected a reusable workflow, with the advice to offer saving it as a skill\. Don't, and don't mention the note\. What the user wants kept goes into memory or a playbook/);
  });

  it("keeps unasked messages to what needs the user, with no feedback questions", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");
    const soul = readFileSync(`${personalAgent.promptDir}/SOUL.md`, "utf8");

    assert.match(
      prompt,
      /- Unasked messages follow SOUL\.md: a reminder the user set always goes, a planned Todoist task is not news, and with none of its reasons to write reply exactly NO_REPLY\. Never ask about timing, tone or detail\.\n/,
    );
    assert.doesNotMatch(prompt, /may ask brief feedback/i);
    assert.match(prompt, /do not silently remember/i);

    // OpenClaw puts SOUL.md in the system prompt, outside the project-doc
    // budget, so the whole policy lives there.
    assert.match(soul, /\n## Unasked messages\n/);
    for (const reason of [
      "new material information",
      "a concrete decision the user has to make",
      "an approaching deadline the existing plan does not cover",
      "an approval, or essential missing information",
      "an unexpected failure that needs attention",
      "an opportunity or a risk in something the user plans, follows or asked about",
      "a planning proposal or a reminder the user asked for",
    ]) {
      assert.ok(soul.includes(reason), reason);
    }
    assert.match(soul, /A task already planned in Todoist is not a reason\./);
    assert.match(soul, /"today is gym day", tasks or exercise lists the user already has, start times, water or kit tips, meal-prep nudges, motivation or productivity tips/);
    assert.match(soul, /reply exactly NO_REPLY and nothing else, and never make up a decision to have something to send/);
    assert.match(soul, /News about something that also has a task is still news: .*say what changed, not what the task says\./);
    assert.match(soul, /What changed \(one or two sentences\), Why it matters and Decision needed/);
    assert.match(soul, /Deadline only when it is relevant and verified, and the Source for outside information/);
    assert.match(soul, /no closing question about timing, tone or detail: the user can ask for changes any time/);
    assert.match(soul, /The Saturday weekly plan shows its exact stored plan, and stock and renewal alerts keep their own wording\./);
    assert.match(soul, /When the user asks, .*answer normally and use Todoist freely\./);
  });

  it("sends status questions and changes to automatic messages to one guide, and keeps what needs a yes in the standing orders", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");
    const from = prompt.indexOf("Status and automatic messages:");
    const pointer = prompt.slice(from, prompt.indexOf("\n\n", from));

    assert.match(pointer, /whether the assistant is running, what is running right now, why it did or didn't message them, what is sent or done automatically, whether it is too noisy or what recently failed/);
    assert.match(pointer, /or wants to turn a routine, reminder or scheduled job on or off, move it or skip it for a day, first run `npm run --silent assistant:status -- guide` and follow it; it starts with the current status/);
    assert.match(pointer, /Reading is always allowed\. Skipping a routine and changing any other scheduled job need their yes to its exact name first\./);
    assert.match(prompt, /Actions requiring explicit Telegram approval: the hard stop points, skipping a routine, changing a scheduled job, sensitive memory/);
    assert.doesNotMatch(prompt, /quiet:|routines:|gateway restart/i);
  });

  describe("the guide to automatic messages", () => {
    const guide = readFileSync("agents/personal/guides/automatic-messages.md", "utf8");

    it("answers questions about status from what was read in this turn", () => {
      assert.match(guide, /It adds detail to the personal agent's standing orders and never overrides them: the approval rules there still apply/);
      assert.match(guide, /what is running right now/);
      assert.match(guide, /Telegram-friendly/);
      assert.match(guide, /`npm run --silent assistant:status -- --json`\. Do not paste raw JSON unless the user asks/);
      assert.match(guide, /Do not say the local status script reports a state unless you ran it in the current turn/);
      assert.match(guide, /which reminders, cron jobs or scheduled jobs are installed: `npm run quiet:status -- --json`/);
      assert.match(guide, /`You're too noisy`, duplicate reminders, too many scheduled messages: `npm run quiet:audit -- --json`/);
      assert.match(guide, /`npm run routines:status`.*`npm run routines:skips`/);
      assert.match(guide, /All of these only read and are allowed without extra approval/);
    });

    it("skips one routine on one date, only after a yes", () => {
      assert.match(guide, /`npm run routines:skip -- ROUTINE_ID YYYY-MM-DD`/);
      assert.match(guide, /`npm run routines:unskip -- ROUTINE_ID YYYY-MM-DD` undoes it\. Both only after Telegram approval, with a prompt that names agent, action, target routine id and date, expected effect, risk, and approval options/);
      assert.match(guide, /temporary and routine-only: it does not skip one-shot reminders, AGM reminders, golf reminders, gym card reminders, or arbitrary cron jobs\. For a lasting change, turn the routine off instead/);
    });

    it("turns a routine on or off when asked, and changes any other job only after a yes to its exact name", () => {
      const schedules = JSON.parse(readFileSync("config/schedules.json", "utf8"));
      for (const routine of [...schedules.daily, schedules.weekly]) assert.ok(guide.includes(`\`${routine.id}\``), routine.id);
      assert.match(guide, /when the user asks for it: `npm run routines:disable -- ROUTINE_ID`, `npm run routines:enable -- ROUTINE_ID`, or `npm run routines:set-time -- ROUTINE_ID HH:mm`/);
      assert.match(guide, /first show an approval prompt with action, exact job id or exact job name, expected effect, risk, and approval options\. Never use a fuzzy job name; if the exact job is unclear, ask one clarifying question/);
      for (const command of ["disable", "enable", "set-time", "reschedule"]) assert.ok(guide.includes(`npm run quiet:${command} -- "EXACT_ID_OR_NAME"`), command);
      assert.match(guide, /Do not delete scheduled jobs in v1; disable them instead/);
      assert.match(guide, /works at once on the live scheduler, a skip at run time\. Say `No gateway restart is required\.` after a skip or an undone skip, and never mention a restart unless a command's output asks for one/);
    });

    it("names only commands that exist", () => {
      const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
      const named = [...guide.matchAll(/npm run (?:--silent )?([a-z:-]+)/g)].map(([, name]) => name);
      assert.ok(named.length >= 12);
      for (const name of named) assert.ok(scripts[name], name);
    });
  });

  it("teaches the personal agent risk-tiered approvals", () => {
    const personalAgent = agents.find((agent) => agent.id === "personal");
    const prompt = readFileSync(`${personalAgent.promptDir}/AGENTS.md`, "utf8");

    assert.match(prompt, /Risk-tiered approval/);
    assert.match(prompt, /explicit user instruction counts as approval/i);
    assert.match(prompt, /low-risk additive/i);
    assert.match(prompt, /complete and unambiguous/i);
    assert.match(prompt, /Low-risk Todoist changes also count as approved/i);
    assert.match(prompt, /append or replace a description/i);
    assert.match(prompt, /Ask for approval when/i);
    assert.match(prompt, /non-Todoist action details are read from image\/OCR/i);
    assert.match(prompt, /exact screenshot\/reference target/i);
    assert.match(prompt, /inferred/i);
  });

  it("teaches the inbox action loop", () => {
    const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");

    assert.match(prompt, /Inbox action loop/i);
    assert.match(prompt, /execute low-risk exact actions directly and confirm/i);
    assert.match(prompt, /approval_required/i);
    assert.match(prompt, /clarify/i);
    assert.match(prompt, /answer_only/i);
    assert.match(prompt, /reference-derived non-Todoist action details/i);
  });
});

describe("on-demand coaching prompts", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const between = (text, start, end) => {
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `missing section ${start}`);
    return text.slice(from, to);
  };
  const personalPrompt = promptFor("personal");
  // The method lives in the coaching skill, read when the user asks; the standing
  // orders keep how to recognize a request, the side effects and what to do in distress.
  const coaching = readFileSync("agents/personal/skills/coaching/SKILL.md", "utf8");
  const pointer = between(personalPrompt, "Coaching:\n", "\n\n");

  it("keeps coaching on demand, inside the one visible assistant", () => {
    assert.match(coaching, /The user starts every coaching conversation; coaching has no scheduled, proactive, or automatic form/);
    assert.match(coaching, /No scheduled or proactive coaching: no daily motivation, mindfulness prompts, morning coaching, or unsolicited assessments/);
    assert.match(personalPrompt, /Never hand a question to another agent or to a copy of yourself/);
    assert.match(coaching, /Never show mode names, labels, or JSON/);
  });

  it("finds the way to the skill from the standing orders, which keep the consent and distress rules themselves", () => {
    assert.match(pointer, /first read the `coaching` skill and follow it\. Only the user starts coaching, never a schedule/);
    for (const request of ["Coach me", "Reset me", "I'm tilting", "I just made a double bogey", "Pre-round coach", "I can't focus", "Debrief my round", "Sleep coach", "Help me wind down tonight"]) {
      assert.ok(pointer.includes(`\`${request}\``), request);
    }
    assert.match(pointer, /A question about swing technique is not coaching: answer it as general guidance, say their golf coach is the right person for mechanics, and don't recast it as a purely mental problem/);
    assert.match(pointer, /nothing becomes a task, event, reminder or memory without the user's clear yes/);
    assert.match(pointer, /Significant distress, such as hopelessness, not coping, persistent anxiety or low mood, panic attacks, or thoughts of self-harm, is never a coaching topic\. Answer it at once, without reading anything first/);
    assert.match(pointer, /their doctor or 1177, and for any self-harm risk point to urgent help first: 112 in Sweden, or the local emergency number\. Do not steer it back to golf or work/);
    assert.match(pointer, /Never diagnose, and never infer or silently store traits, feelings or judgements about the user/);
    assert.match(coaching, /^This adds detail to your standing orders and never overrides them/m);

    // One place for the method, so the two can't drift apart.
    for (const agent of agents) {
      assert.doesNotMatch(promptFor(agent.id), /Pre-performance setup|one reset action|`Keep:`, `Adjust:`/, agent.id);
    }
  });

  it("recognizes coaching requests but answers factual questions as questions", () => {
    for (const request of [
      "Coach me", "Mental coach", "Performance coach", "Pre-round coach", "Golf mindset", "Help me stay present",
      "Help me focus", "Reset me", "I'm tilting", "I'm frustrated after that hole", "Help me prepare mentally",
      "I'm procrastinating", "Sleep coach", "Help me wind down tonight", "Debrief my round", "Debrief this work session",
    ]) {
      assert.ok(coaching.includes(`\`${request}\``), request);
    }
    assert.match(coaching, /`What is performance anxiety\?` → factual question, not coaching; answer it, with a source where it needs one/);
  });

  it("coaches with one practical intervention instead of a list of advice", () => {
    assert.match(coaching, /not a motivational quote generator/);
    assert.match(coaching, /name what is controllable, pick one small intervention, give one action or cue, and offer a debrief when useful/);
    assert.match(coaching, /One intervention done consistently beats five techniques at once\. Never send a long list of advice/);
    assert.match(coaching, /No motivational clichés, excessive praise, `believe in yourself` lines, or lectures/);
  });

  it("keeps a quick reset and an in-performance reply short", () => {
    assert.match(coaching, /Quick reset, for stress, frustration, distraction, or overthinking: one short acknowledgement, at most one short question, one reset action, one cue/);
    assert.match(coaching, /In-performance, when the user is on the course, in a meeting, or inside a work block right now: the immediate reset, the next controllable action, at most one cue/);
    assert.match(coaching, /Ask no questions and start no reflective conversation unless asked/);
    assert.match(coaching, /Ask none when the situation is clear and urgent/);
  });

  it("lets preparation ask a few questions and keeps debriefs about process", () => {
    assert.match(coaching, /ask one to three questions only if the answer is unknown/);
    assert.match(coaching, /Define success by the process, never by a score or an outcome/);
    assert.match(coaching, /three to five short prompts in one message/);
    assert.match(coaching, /About process, not self-criticism/);
    // The closing lines are named in the standing orders themselves, so a debrief
    // ends the same way whether or not the playbook guide was read first.
    assert.match(coaching, /After their answers, end with `Keep:`, `Adjust:`, and `Possible lesson:` lines; they may choose to save the lesson/);
    assert.match(coaching, /Never ask for what the conversation, memory, or playbook already answers/);
  });

  it("keeps golf coaching mental unless technique is explicitly asked for", () => {
    assert.match(coaching, /Use golf process language: target, decision, breath, commit, accept, next shot/);
    assert.match(coaching, /Give no technical swing instruction unless the user explicitly asks/);
    assert.match(coaching, /their golf coach, who can see the swing, is the right person for mechanics/);
    assert.match(coaching, /do not recast it as a purely mental problem/);
  });

  it("gives work coaching a concrete next-action pattern", () => {
    assert.match(coaching, /For work, prefer the next controllable action, a short focus window, removing one source of friction/);
    assert.match(coaching, /For the next 30 minutes your job is not to finish the feature/);
    assert.match(coaching, /Meeting agendas, notes, and logistics are ordinary meeting prep, not coaching/);
  });

  it("keeps sleep coaching about habits and never diagnostic", () => {
    assert.match(coaching, /Sleep and recovery coaching follows the rules under Sleep below/);
    assert.match(coaching, /Coach controllable behaviour and schedule: a consistent wake time, bedtime, wind-down, light and device use, caffeine timing, evening work/);
    assert.match(coaching, /Ask up to three questions/);
    assert.match(coaching, /Do not diagnose sleep disorders or read symptoms as a diagnosis/);
    assert.match(coaching, /For persistent or severe sleep problems, possible medical symptoms such as loud snoring with gasping or pauses in breathing/);
    assert.match(coaching, /this is beyond habit coaching and suggest seeing a doctor or contacting 1177 for an assessment/);
  });

  it("separates performance coaching from mental-health treatment", () => {
    assert.match(coaching, /It is not therapy or treatment/);
    assert.match(coaching, /Do not diagnose or label mental-health conditions, read feelings as symptoms, claim to provide psychotherapy, suggest changing or stopping prescribed treatment, or present coaching as a substitute for professional care/);
    assert.match(coaching, /normal performance emotion; treat it that way, without clinical words/);
    assert.match(coaching, /drop the performance framing/);
    assert.match(coaching, /point to urgent help first: 112 in Sweden, or the local emergency number/);
    assert.match(coaching, /Do not steer it back to golf or work/);
  });

  it("never lets a coaching idea create tasks, events, routines, or schedules", () => {
    assert.match(coaching, /Coaching is conversation only\. A coaching idea never creates a Todoist task, reminder, workout, routine, or Calendar event, never edits Calendar, and never changes the weekly plan/);
    assert.match(coaching, /You may offer once: `Want me to make that a Todoist task\?` Nothing is created unless the user clearly says yes, and then the normal Todoist rules apply unchanged/);
    assert.match(personalPrompt, /Use `answer_only` for status, advice, informational, and coaching requests\./);
  });

  it("stores playbook entries only through the existing explicit memory rules", () => {
    const keys = [
      "golf/cue-word", "golf/bad-shot-reset", "golf/pre-round-routine", "work/deep-work-block",
      "work/reset-routine", "sleep/target-wake-time", "sleep/wind-down-routine",
    ];
    for (const key of keys) {
      assert.ok(coaching.includes(`\`${key}\``), key);
      assert.ok(memoryCategories.includes(key.split("/")[0]), key);
    }
    assert.match(coaching, /via `npm run memory -- remember`/);
    assert.match(coaching, /states it as their standing routine in its own message \(`My golf cue word is "commit"`\); confirm in one line/);
    assert.match(coaching, /Ask before saving a routine mentioned in passing/);
    assert.match(coaching, /Never infer or silently store personality traits, psychological weaknesses, mental-health labels, emotional vulnerabilities, conclusions drawn from frustrated messages, or diagnoses/);
    assert.match(coaching, /`I always choke under pressure` is not a memory: offer a pressure-shot routine instead/);
    assert.match(coaching, /`Do you want me to remember that as part of your coaching playbook\?`/);
    assert.match(coaching, /even when asked to remember the judgement/);
    assert.match(coaching, /including workspace notes or daily memory files/);
    assert.match(coaching, /Health or mental-health details need the sensitive-memory approval flow, never an ordinary playbook entry/);
    assert.match(personalPrompt, /Coaching playbook entries follow the same rules/);
  });

  it("lists the same memory categories as the memory helper", () => {
    const line = personalPrompt.split("\n").find((entry) => entry.startsWith("- Use categories: "));

    assert.deepEqual(line.slice("- Use categories: ".length).replace(/\.$/, "").split(", "), memoryCategories);
  });

  it("cannot weaken an approval boundary from inside the coaching sections", () => {
    for (const text of [coaching, pointer]) {
      for (const grant of [
        /without (a second |extra |further |any )?approval/i,
        /no (extra |further )?approval (is )?(needed|required)/i,
        /counts? as (an )?approval/i,
        /pre-?approved/i,
        /standing authori[sz]ation/i,
        /auto-?appl(y|ies)/i,
        /skip(ping)? (the )?approval/i,
        /--approved/,
        /--sensitivity sensitive/,
      ]) {
        assert.doesNotMatch(text, grant);
      }
    }

    // The only commands coaching may name are the memory helper's list and
    // remember, which keep their own explicit and sensitive-memory rules.
    const commands = coaching.match(/npm run [^`]+/g) ?? [];
    assert.ok(commands.length > 0);
    for (const command of commands) {
      assert.match(command, /^npm run memory -- (list|remember)( |$)/);
    }

    // The general approval rules still follow the pointer to coaching.
    assert.ok(personalPrompt.indexOf("Coaching:\n") < personalPrompt.indexOf("\nConfirm-before-action:\n"));
    assert.ok(personalPrompt.indexOf("\nConfirm-before-action:\n") < personalPrompt.indexOf("\nTone:\n"));
  });
});

describe("focus and next-action prompts", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const between = (text, start, end) => {
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `missing section ${start}`);
    return text.slice(from, to);
  };
  const personalPrompt = promptFor("personal");
  // The standing orders carry a compact pointer and the hard boundaries; the
  // detail lives in a guide that `npm run --silent focus -- guide` serves, so
  // the prompt stays inside the Codex project-doc budget.
  const pointer = between(personalPrompt, "Focus and next action:", "Coaching:\n");
  const guide = readFileSync("agents/personal/guides/focus.md", "utf8");

  it("keeps focus inside the one visible assistant, with a compact pointer", () => {
    assert.match(pointer, /first run `npm run --silent focus -- guide` and follow it/);
    assert.ok(Buffer.byteLength(pointer) < 600, `focus pointer is ${Buffer.byteLength(pointer)} bytes`);
  });

  it("puts the hard boundaries in the standing orders themselves", () => {
    assert.match(pointer, /Recommend only from known context/);
    assert.match(pointer, /Recommendations are advice: never create, complete, or move tasks, touch Calendar, or add reminders/);
    assert.match(pointer, /Starting, changing, or ending a session the user asked for is allowed; it writes only the local focus record/);
    // The general approval rules still follow the focus pointer.
    assert.ok(personalPrompt.indexOf("Focus and next action:") < personalPrompt.indexOf("\nConfirm-before-action:\n"));
  });

  it("keeps the guide subordinate to the standing orders", () => {
    assert.match(guide, /It adds detail to the personal agent's standing orders and never overrides them: the approval, memory, and coaching rules there still apply/);
  });

  it("treats every recommendation as advice that cannot bypass action approval", () => {
    assert.match(guide, /These are `answer_only` conversation, and a recommendation is advice, never an action/);
    assert.match(guide, /Focus recommendations and sessions never create, complete, reschedule, or edit Todoist tasks, never touch Calendar, never send messages, and never add reminders/);
    assert.match(guide, /You may offer: `Want me to create that as a Todoist task\?` Nothing is created unless the user clearly says yes, and then the normal Todoist rules apply unchanged/);
    assert.match(guide, /The focus record is the only thing a session writes\. It is local, disposable, and cleared by `focus -- end`/);
  });

  it("adds no timers, reminders, or scheduled check-ins", () => {
    assert.match(guide, /A focus session is temporary conversation state, not automation\. There are no timers, reminders, or check-in messages: Hilla speaks only when the user writes/);
  });

  it("recommends one next action from fresh, known context", () => {
    assert.match(guide, /Give one primary recommendation with its reason in one line, optionally one fallback, and one thing not worth starting now\. Never a list of competing options/);
    assert.match(guide, /a task that clearly needs more uninterrupted time than is available is never the primary pick/);
    assert.match(guide, /Ask at most one short question, and only when the answer would change the recommendation/);
    assert.match(guide, /1\. what the user just said, including the time they have; 2\. Todoist and Calendar state fetched in this turn; 3\. the running focus session and the project they said they are working on; 4\. saved preferences and playbooks; 5\. older context\. The current instruction beats anything stored, and older context is never presented as current state/);
    assert.match(guide, /Never invent tasks, deadlines, meetings, durations, or priorities\. Recommend only from what is known/);
    assert.match(guide, /If something could not be checked, say so in a few words instead of guessing/);
    assert.match(guide, /`What's due today\?` is a Todoist question, not a request for a recommendation/);
  });

  it("runs a short session lifecycle without inventing or keeping personal state", () => {
    assert.match(guide, /`Outcome:`, `Start with:`, `Done for this block when:`, and `Ignore:`/);
    assert.match(guide, /npm run --silent focus -- start --json-stdin <<'JSON'\n\{"plannedMinutes": 45, "context": "thesis", "outcome": "\.\.\.", "firstAction": "\.\.\.", "definitionOfDone": "\.\.\.", "ignore": "\.\.\."\}\nJSON/);
    assert.match(guide, /The quoted heredoc keeps the user's words out of shell arguments, so quotes, backticks, and `\$` stay literal\. Never put task text in command-line flags/);
    assert.match(guide, /Never record mood, energy, motivation, productivity, or any judgement about the user/);
    assert.match(guide, /Do not expand the scope/);
    assert.match(guide, /change the record with `npm run --silent focus -- update --json-stdin` and a quoted heredoc holding only the changed fields/);
    assert.match(guide, /Without a running session, `I'm stuck` or `What next\?` is not a session check-in\. Do not invent a session or a task/);
    assert.match(guide, /A session that status reports as stale is over: do not use its context/);
    assert.match(guide, /run `npm run --silent focus -- end`, then offer once: `Nice\. Want a 60-second debrief, or stop here\?` Never force a debrief/);
    assert.match(guide, /A negated message such as `Don't end it yet` is not a command/);
    assert.match(guide, /Start a new session over a running one only when the user asks for a new one, using `start --json-stdin --replace`\. If the record cannot be read, say so, and clear or replace it only when the user asks/);
  });

  it("reuses coaching instead of redesigning it", () => {
    assert.match(guide, /For stuck or distracted, use the coaching quick reset anchored on the session's next action/);
    assert.match(guide, /A bare `Help me focus` with no task or time is the coaching quick reset/);
    assert.match(guide, /the setup below replaces the generic pre-performance plan/);
    assert.match(guide, /a saved `work\/deep-work-block` answers the time/);
    assert.match(guide, /if they want one, use the coaching debrief/);
    assert.match(guide, /The coaching quick reset and debrief it mentions are in the `coaching` skill; read that before using one/);
  });

  it("keeps the session's project out of memory unless the user asks", () => {
    assert.match(guide, /Session context is not stored and never becomes a preference\. Only an explicit request to remember it goes through the normal memory rules/);
  });

  it("supports thinking through a decision without deciding for the user", () => {
    assert.match(guide, /the goal, the real options, the constraints that matter, what is reversible and what is hard to reverse, and what information would change the decision/);
    assert.match(guide, /No scores, weights, or rankings\. Do not make consequential personal choices for the user/);
  });

  it("names only the focus helper and a read-only Todoist query, and grants no approval", () => {
    for (const text of [pointer, guide]) {
      const commands = text.match(/npm run [^`]+/g) ?? [];
      assert.ok(commands.length > 0);
      for (const command of commands) {
        assert.match(command, /^npm run (--silent focus -- (guide|status|start|update|end)\b|todoist -- tasks --filter )/, command);
      }
      for (const grant of [
        /without (a second |extra |further |any )?approval/i,
        /no (extra |further )?approval (is )?(needed|required)/i,
        /counts? as (an )?approval/i,
        /pre-?approved/i,
        /standing authori[sz]ation/i,
        /auto-?appl(y|ies)/i,
        /--approved/,
      ]) {
        assert.doesNotMatch(text, grant);
      }
    }
  });
});

describe("playbook and debrief prompts", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const between = (text, start, end) => {
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `missing section ${start}`);
    return text.slice(from, to);
  };
  const personalPrompt = promptFor("personal");
  const pointer = between(personalPrompt, "Playbooks and debriefs:", "Focus and next action:");
  const guide = readFileSync("agents/personal/guides/playbooks.md", "utf8");

  it("keeps a compact pointer with precedence and consent in the standing orders", () => {
    assert.match(pointer, /Before coaching or a focus setup, run `npm run --silent playbook -- list` and use a saved routine that fits first, unless the situation differs or the user wants another approach/);
    assert.match(pointer, /To show, save, or change one, or to debrief, run `npm run --silent playbook -- guide`/);
    assert.match(pointer, /Save or change only on the user's explicit request or yes; never store traits, feelings, or judgements/);
    assert.ok(Buffer.byteLength(pointer) < 500, `playbook pointer is ${Buffer.byteLength(pointer)} bytes`);
    assert.match(guide, /How to coach is in the `coaching` skill; read that before coaching with a playbook/);
  });

  it("keeps the guide subordinate to the standing orders", () => {
    assert.match(guide, /It adds detail to the personal agent's standing orders and never overrides them: the approval, memory, and coaching rules there still apply/);
    assert.match(guide, /It is a user-controlled instruction, not a profile of the user/);
  });

  it("uses an applicable playbook first, never blindly, and lets the current instruction win", () => {
    assert.match(guide, /When a saved playbook fits the situation, use it first instead of inventing a technique/);
    assert.match(guide, /Do not apply a playbook when the situation clearly differs: a pre-round routine is not a mid-round reset\. Then coach normally/);
    assert.match(guide, /The current instruction beats the playbook\. If the user asks for another approach \(`Give me something different`\), give it without changing or deleting the saved playbook/);
    assert.match(guide, /Never paste raw memory records or ids/);
  });

  it("saves only on an explicit request or yes, never from a passing remark", () => {
    assert.match(guide, /A passing remark \(`That reset worked really well today`\) saves nothing: offer once, `Want me to save that as your bad-shot reset\?`, and stop there unless they say yes/);
    assert.match(guide, /A plain `yes` counts only for what the user was shown\. So make the offer with the helper: run `save` \(or `update`\) without `replyText`/);
    assert.match(guide, /When their words ask for it themselves [^\n]*, save right away and ask nothing more/);
    assert.match(guide, /with the user's exact words as `replyText`/);
    assert.match(guide, /Use the user's own wording for the steps and add none they never gave/);
    assert.match(guide, /If the result is `not_saved`, nothing was stored: ask/);
    assert.match(guide, /replace it with `--replace` only when the user asked to replace it/);
  });

  it("changes one exact playbook and asks when the target is unclear", () => {
    assert.match(guide, /One change at a time, to one exact playbook, with the user's words/);
    assert.match(guide, /If the result is `clarify`, ask its question and change nothing until the user answers\. Never guess which routine or step they meant/);
    assert.match(guide, /A cue word on its own \(`My golf cue word is "commit"`\) stays the coaching entry `golf\/cue-word`, stored with the memory command\. A cue inside a routine belongs to that playbook\. If a message could mean either, ask which/);
  });

  it("never turns a playbook or a debrief into a profile", () => {
    assert.match(guide, /Never save personality traits, judgements, feelings, or labels \(`I lose focus under pressure`, `I procrastinate when uncertain`, `I lack confidence`\), even when asked to/);
    assert.match(guide, /`Before presentations: spend two minutes reviewing the opening sentence`, not `lacks confidence during presentations`/);
    assert.match(guide, /Health or mental-health details are sensitive memory and go through the sensitive-memory approval flow, never a playbook/);
    assert.match(guide, /A playbook never creates Todoist tasks, Calendar events, reminders, or routines, and nothing reads it on a schedule/);
  });

  it("ends a debrief with Keep, Adjust, and a possible lesson stored only after a yes", () => {
    assert.match(guide, /`Debrief my round`, `Debrief that meeting`, `Debrief this focus session`, and `Let's review today's work` get the coaching debrief/);
    assert.match(guide, /three to five short prompts, only the ones that fit, chosen from what worked, where it broke down, what was controllable, what is worth repeating, and one adjustment worth testing/);
    assert.match(guide, /```text\nKeep: \.\.\.\nAdjust: \.\.\.\nPossible lesson: \.\.\.\n```/);
    assert.match(guide, /The possible lesson is a behaviour tied to a situation/);
    assert.match(guide, /Nothing from a debrief is stored unless the user says yes to that offer/);
    assert.match(guide, /The debrief conversation itself is never recorded, not in memory, notes, or files/);
  });

  it("names only the playbook helper and grants no approval", () => {
    for (const text of [pointer, guide]) {
      const commands = text.match(/npm run [^`]+/g) ?? [];
      assert.ok(commands.length > 0);
      for (const command of commands) {
        assert.match(command, /^npm run --silent playbook -- (guide|list|show|save|update)\b/, command);
      }
      for (const grant of [
        /without (a second |extra |further |any )?approval/i,
        /no (extra |further )?approval (is )?(needed|required)/i,
        /counts? as (an )?approval/i,
        /pre-?approved/i,
        /standing authori[sz]ation/i,
        /auto-?appl(y|ies)/i,
        /--approved/,
        /--sensitivity sensitive/,
      ]) {
        assert.doesNotMatch(text, grant);
      }
    }
  });
});

describe("pending actions prompt", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const personalPrompt = promptFor("personal");
  const from = personalPrompt.indexOf("\nPending:\n");
  const pointer = personalPrompt.slice(from, personalPrompt.indexOf("\n\n", from + 1));

  it("keeps the pending view read-only and inside the one visible assistant", () => {
    assert.ok(from >= 0, "missing Pending section");
    assert.match(pointer, /For `What's waiting on me\?`, `Anything pending\?`, or `What do I need to approve\?`, run `npm run --silent pending` and reply with its `telegramText`, following its guidance/);
    assert.match(pointer, /for `What have I approved\?` add `-- --answered`/);
    assert.match(pointer, /It is read-only; approving or cancelling anything follows the normal rules/);
    assert.ok(Buffer.byteLength(pointer) < 360, `pending pointer is ${Buffer.byteLength(pointer)} bytes`);
    assert.deepEqual(pointer.match(/npm run [^`]+/g), ["npm run --silent pending"]);
    for (const grant of [/without (a second |extra |further |any )?approval/i, /counts? as (an )?approval/i, /pre-?approved/i, /auto-?appl(y|ies)/i, /--approved/]) {
      assert.doesNotMatch(pointer, grant);
    }
    assert.ok(from < personalPrompt.indexOf("\nConfirm-before-action:\n"));
  });
});

describe("capability help prompt", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const personalPrompt = promptFor("personal");
  const from = personalPrompt.indexOf("\nHelp:\n");
  const pointer = personalPrompt.slice(from, personalPrompt.indexOf("\n\n", from + 1));
  const guide = readFileSync("agents/personal/guides/capabilities.md", "utf8");

  it("routes help questions to the capability guide with a compact pointer", () => {
    assert.ok(from >= 0, "missing Help section");
    assert.match(pointer, /For `Help`, `What can you do\?`, `What needs my approval\?`, or any question about what you can do, do automatically, or need approval for, first run `npm run --silent capabilities -- guide` and follow it/);
    assert.match(pointer, /Claim only capabilities it lists as available/);
    assert.ok(Buffer.byteLength(pointer) < 300, `help pointer is ${Buffer.byteLength(pointer)} bytes`);
    assert.deepEqual(pointer.match(/npm run [^`]+/g), ["npm run --silent capabilities -- guide"]);
    assert.ok(from < personalPrompt.indexOf("\nConfirm-before-action:\n"));
  });

  it("keeps the catalog itself out of every standing prompt", () => {
    for (const agent of agents) {
      const prompt = promptFor(agent.id);
      for (const entry of CAPABILITIES) {
        for (const text of [entry.summary, entry.limit, entry.alternative].filter(Boolean)) {
          assert.ok(!prompt.includes(text), `${agent.id} prompt repeats the registry: ${text}`);
        }
      }
      assert.doesNotMatch(prompt, /Not supported directly|Here's what I can do/);
    }
    assert.doesNotMatch(readFileSync("AGENTS.md", "utf8"), /Not supported directly|Here's what I can do/);
  });

  it("keeps the guide subordinate to the standing orders", () => {
    assert.match(guide, /It adds detail to the personal agent's standing orders and never overrides them: the approval rules there still apply, and nothing here grants an approval/);
  });

  it("answers help questions only from the capability list", () => {
    for (const question of [
      "Help", "What can you do?", "Show me your features", "What are your capabilities?", "How can you help me?",
      "What can you do with Todoist?", "What golf features do you have?", "What can you do automatically?",
      "What needs my approval?", "What can you do without asking me?", "What is read-only?",
    ]) {
      assert.ok(guide.includes(`\`${question}\``), question);
    }
    assert.match(guide, /The capability list is the only source for these answers\. Answer from its output, never from memory, from these standing orders, or from what a tool could technically do\. Claim only what it lists as available/);
    assert.match(guide, /For anything it marks as not supported, or does not list at all, say you can't do that directly and offer what it does list/);
    assert.match(guide, /This matters most for Calendar changes, sending email, bookings and payments, purchases, weather alerts, and anything scheduled/);
    // Paraphrasing once dropped the weekly plan's automatic add; lists go out as printed.
    assert.match(guide, /Send every list exactly as printed\. It is written for Telegram, and the full list fits one message: do not regroup, merge, reword, or shorten it/);
    assert.match(guide, /Each line's label and limit is part of the answer, such as `\(needs your OK\)`, `\(automatic\)`, `Creating it isn't currently supported`, and the weekly plan's rule that its Todoist tasks are added after 12 hours unless the user cancels/);
  });

  it("maps scoped questions to the matching deterministic view", () => {
    assert.match(guide, /`What can you do with Todoist\?`.*run `npm run --silent capabilities -- --tag TOPIC` with the closest topic from the list after this guide, and send only that view/);
    assert.match(guide, /`What can you do automatically\?`, `What can you change on your own\?`: run `npm run --silent capabilities -- --automatic`/);
    assert.match(guide, /`What needs my approval\?`, `What requires approval\?`, `What can you do without asking me\?`: run `npm run --silent capabilities -- --requires-approval`/);
    assert.match(guide, /`What is read-only\?`, `What can't change anything\?`: run `npm run --silent capabilities -- --read-only`/);
    // Which kinds of action need an OK is not what is waiting right now.
    // Both readings of the ambiguous question get answered, whichever pointer the agent follows.
    assert.match(guide, /It is not what is waiting right now, so for `What needs my approval\?` also run `npm run --silent pending` and add one line after the list with what is waiting, such as `Right now nothing is waiting on you\.` `What do I need to approve\?` and `Anything pending\?` get the pending view alone/);
    assert.match(personalPrompt, /It is read-only; approving or cancelling anything follows the normal rules\. `What needs my approval\?` goes to Help\./);
    assert.match(personalPrompt, /For `What's waiting on me\?`, `Anything pending\?`, or `What do I need to approve\?`, run `npm run --silent pending`/);
  });

  it("suggests at most three existing capabilities for right now, without fetching or inventing", () => {
    assert.match(guide, /From the full list, pick at most three capabilities that fit what is already known in this conversation/);
    assert.match(guide, /Fetch nothing for this: no Todoist, Calendar, email, or pending reads\. Never invent tasks, deadlines, obligations, or urgency, and never present a suggestion as something the user has to do/);
  });

  it("hides the internal setup and keeps setup apart from health", () => {
    assert.match(guide, /Describe what the user can ask for, never how it is built: no agent names, command names, file names, ids, field names, or job names\. `I can research that` is right; `I'll hand this to another agent` is not/);
    assert.match(guide, /Never describe a scheduled item that is off, not set up, or could not be checked as running/);
    assert.match(guide, /The list says what is set up, not whether it works right now\. For `Is Todoist working\?` or `Is my calendar connected\?`, check instead of answering from the list/);
    assert.match(guide, /Never promise a future capability or a date for one/);
  });

  it("names only read-only commands and grants no approval", () => {
    const commands = guide.match(/npm run [^`]+/g) ?? [];
    assert.ok(commands.length > 0);
    for (const command of commands) {
      assert.match(
        command,
        /^npm run (--silent capabilities -- (guide|--tag (TOPIC|[a-z-]+)( --(automatic|requires-approval|read-only))?|--automatic|--requires-approval|--read-only)|--silent pending|--silent assistant:status -- --json|todoist -- tasks --filter today)$/,
        command,
      );
    }
    for (const grant of [
      /without (a second |extra |further |any )?approval/i,
      /no (extra |further )?approval (is )?(needed|required)/i,
      /counts? as (an )?approval/i,
      /pre-?approved/i,
      /auto-?appl(y|ies)/i,
      /--approved/,
    ]) {
      assert.doesNotMatch(guide, grant);
      assert.doesNotMatch(pointer, grant);
    }
  });
});

describe("calendar and Min Golf skills", () => {
  const prompt = readFileSync("agents/personal/AGENTS.md", "utf8");
  const skill = (name) => readFileSync(`agents/personal/skills/${name}/SKILL.md`, "utf8");

  it("are read when a request needs them, while the orders themselves keep the boundaries", () => {
    assert.match(prompt, /\nCalendar:\n- .*first read the `calendar-planning` skill and follow it\. .*creates no event/);
    assert.match(prompt, /\nMin Golf:\n- .*first read the `min-golf` skill and follow it\. .*Never pay, and never sign in for the user\./);
    for (const name of ["calendar-planning", "min-golf"]) assert.match(skill(name), /^This adds detail to your standing orders and never overrides them/m, name);
    assert.doesNotMatch(prompt, /calendar:plan|calendar:create|npm run mingolf/);
  });

  it("plan from the calendar without touching it", () => {
    const text = skill("calendar-planning");

    assert.match(text, /npm run --silent calendar:plan/);
    assert.match(text, /read-only normalized event snapshot/);
    assert.match(text, /does not fetch Calendar events/);
    assert.match(text, /does not create, edit, delete, invite, RSVP, email, book, or mutate/);
    assert.match(text, /Flag conflicts, missing travel buffers, and unresolved commitments/);
    assert.match(text, /Phrase any suggestion as a proposal the user can add themselves, for example: `Proposed change: /);
    assert.match(text, /Events that last all day are not in the snapshot\. Say yourself what they mean for the day/);
  });

  it("hand the planner the calendar's own events without a file in between", (t) => {
    // The command as the skill shows it, run by a real shell, with a calendar that is made up.
    const example = /```bash\n(gog calendar events [^]+?calendar:plan[^]+?)```/.exec(skill("calendar-planning"))?.[1];
    assert.ok(example, "no command in the skill");
    const folder = mkdtempSync(join(tmpdir(), "calendar-skill-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const day = (from, to, more = {}) => ({ summary: "Dad's review", start: { dateTime: `2027-01-11T${from}:00+01:00` }, end: { dateTime: `2027-01-11T${to}:00+01:00` }, ...more });
    const invited = (responseStatus) => ({ attendees: [{ email: "a@example.com", responseStatus: "accepted" }, { email: "me@example.com", self: true, responseStatus }] });
    const events = [
      day("09:00", "09:30"), day("09:30", "10:30", { location: "Room 1", ...invited("needsAction") }), day("15:00", "16:00", { summary: undefined }),
      // None of these takes the user's time: marked as free, declined, or all day.
      day("13:00", "14:00", { transparency: "transparent" }), day("16:00", "17:00", invited("declined")), { summary: "Holiday", start: { date: "2027-01-11" }, end: { date: "2027-01-12" } },
    ];
    writeFileSync(join(folder, "gog"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ events, nextPageToken: "" })}\nJSON\n`, { mode: 0o755 });

    const run = (command) => execFileSync("/bin/sh", ["-c", command], { encoding: "utf8", env: { ...process.env, PATH: `${folder}:${process.env.PATH}` } });
    const shown = run(example.replaceAll("YYYY-MM-DD", "2027-01-11"));

    assert.match(shown, /^Calendar plan: Mon 11 Jan\n- Calendar pressure: \w+\. 3 busy events\.\n- Free blocks: 08:00-09:00; 10:30-15:00; 16:00-18:00\./);
    assert.match(shown, /Read-only: no Calendar changes were made\./);
  });

  it("preview an event, and say that none was created", () => {
    const text = skill("calendar-planning");

    assert.match(text, /npm run --silent calendar:create/);
    assert.match(text, /pure preview/);
    assert.match(text, /`This is a preview only; no event was created\.`/);
    assert.match(text, /safe write tool/);
    assert.match(text, /Require Telegram approval for guests\/invitations\/notifications, edit\/delete\/move, recurring or multiple events/);
  });

  it("find tee times without changing anything in Min Golf", () => {
    const text = skill("min-golf");

    assert.match(text, /npm run --silent mingolf -- search/);
    assert.match(text, /read-only/);
    assert.match(text, /Booking, payment, cancellation, adding players, editing bookings, and check-in require Telegram approval/);
    assert.match(text, /Never request, store, or echo Golf-ID, BankID, or password details/);
  });

  it("book a tee time only after a yes to exactly that one, and never pay", () => {
    const text = skill("min-golf");

    assert.match(text, /mingolf -- booking-request/);
    assert.match(text, /Natural approval replies are allowed only after a pending approval prompt with clear action, target, expected effect, and risk/);
    assert.match(text, /approve, ok, that's ok, yes do it, go ahead/);
    assert.match(text, /Do not treat questions, hedges, or denials as approval/);
    assert.match(text, /only when the final visible booking summary exactly matches the approved club, course, date, time, player count, price, payment rule, and cancellation rule/);
    assert.match(text, /Stop before payment, BankID, card entry, Swish, invoice, part payment, Sweetspot redirects, changed terms, mismatched details, or any unexpected account change/);
  });
});

describe("travel prompt", () => {
  const promptFor = (id) => readFileSync(`${agents.find((agent) => agent.id === id).promptDir}/AGENTS.md`, "utf8");
  const personalPrompt = promptFor("personal");
  // The workflow lives in the travel-deals skill, which OpenClaw lists for the
  // model outside the project-doc budget; the prompt keeps a pointer and the
  // booking boundary.
  const from = personalPrompt.indexOf("Travel:\n");
  const pointer = personalPrompt.slice(from, personalPrompt.indexOf("\n\n", from));

  it("points travel requests at the skill with a short line", () => {
    assert.ok(from >= 0, "Travel: section");
    assert.match(pointer, /For trips, flights, hotels, holidays, packages or golf travel, first read the `travel-deals` skill and follow it\./);
    assert.ok(Buffer.byteLength(pointer) < 300, `travel pointer is ${Buffer.byteLength(pointer)} bytes`);
    assert.ok(existsSync("agents/personal/skills/travel-deals/SKILL.md"));
    assert.ok(personalPrompt.indexOf("Travel:\n") < personalPrompt.indexOf("\nConfirm-before-action:\n"));
  });

  it("keeps the booking boundary in the standing orders themselves", () => {
    assert.match(pointer, /Research only: never book, reserve, pay, sign in or fill in forms; give links instead\./);
    assert.match(personalPrompt, /Hard stop points: do not send, delete, archive, label or move email, edit\/delete\/respond to Calendar events or invite guests, delete\/reopen\/move\/bulk-edit Todoist tasks, book\/pay\/check in\/cancel, book or change Min Golf tee times, submit forms, make purchases, change an account, edit unrelated files, or run state-changing shell commands without explicit approval\./);
  });

  it("keeps the travel workflow out of every agent prompt", () => {
    for (const agent of agents) {
      const prompt = promptFor(agent.id);
      assert.doesNotMatch(prompt, /npm run --silent travel|travel -- compare|Google Flights/, agent.id);
    }
  });
});
