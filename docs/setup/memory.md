# Memory Setup

Memory Phase 1 stores explicit local preferences in:

```bash
.openclaw/state/memory/preferences.json
```

The file is local generated state and is not committed. It is meant for preferences and reusable guidance, not secrets.

## Commands

Remember a preference. The text goes in as JSON through a quoted heredoc, so the shell never reads it, and `sensitivity` says whether it is an ordinary preference (`low`) or a private matter (`sensitive`); without it nothing is stored:

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"food","key":"breakfast","value":"likes Greek yogurt with berries","avoid":"none","sensitivity":"low"}
JSON
```

List memories, each with the days it holds. `--all` is for reviewing them: it adds the sensitive ones and those that are over or were replaced:

```bash
npm run memory -- list
npm run memory -- list --category food
npm run memory -- list --all
```

Hilla runs the plain `list` before it suggests, plans or judges something personal in the chat, such as a dinner or a training session. When a sensitive memory may rule out a food, that list says so without saying which, and Hilla tells the user to look at the ingredients instead of calling a dish safe for them.

Forget a memory:

```bash
npm run memory -- forget --id MEMORY_ID
```

## Names

A memory is called by its category and its key, such as `food/breakfast`. The assistant makes the key up, so a key is no more than its words: `Gym Days`, `gym_days` and `gym-days` are one memory, and so are `äter-frukost` and `ater frukost` (`scripts/lib/memory-names.mjs`). What the user says now changes the memory that has the name; the answer says what it said before.

Each preference that code reads has one name. Other names for it, in English, Swedish and Finnish, lead there:

- `food/recipe-language`, the language of the recipes in weekly plans. It is remembered in the user's own words (`recept på finska, tack`). Plans write Swedish or Finnish, so for anything else nothing is stored, and the assistant is told to say so and ask.
- `tone/message-language`, the language Hilla writes in whatever the chat's is: English, Swedish or Finnish. Without it, Hilla goes by the user's latest message ([Languages](../architecture/project-structure.md#languages)).
- `golf/normal-week` and `golf/cue-word`, for the weekly plan's golf.
- `golf/cue-word`, `work/deep-work-block` and `sleep/target-wake-time`, for [coaching](#coaching-playbook).

Memories from before this keep their spelling in the file until they change, and are read under these names. Where one thing was saved twice then, the newest counts.

## What Takes The Place Of What

The newest word counts. Under one name there is one memory that lasts, so a change under the same name simply changes it. But people change their mind in new words: `likes salmon` one autumn, `ei syö enää kalaa` the next. So before a memory is stored, the store looks for ordinary ones that may be about the same thing (`scripts/lib/memory-related.mjs`): a shared word, one that means the same in English, Swedish or Finnish, or a food. That is a comparison of words, not a call to a model.

If it finds any, nothing is stored yet. They come back in `related`, with the days they were saved, and the assistant runs the command again with `replaces`: the ids of those that no longer hold, or `"none"` when they all do. When it can't tell, and it matters, it asks the user.

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"food","key":"dislikes","value":"ei syö enää kalaa","avoid":["fish"],"replaces":["MEMORY_ID"],"sensitivity":"low"}
JSON
```

- What is replaced stays in the file as it was, and nothing uses it any more. `list --all` shows it, marked `over` and with what replaced it (`replacedBy`), so what held once can be told from what holds now. It is gone when the user asks to forget it.
- Forgetting the newer one brings the older one back, and the answer says so.
- With a last day (`until`), the newer one only stands in for the older one while it holds: `vegan in January` doesn't end `salmon twice a week`, which is marked `pausedUntil` and counts again in February.
- The words can't show everything. When nothing seems related, the memory is stored, and the answer lists what else its category has (`others`), for the assistant to look over.
- A saved routine is changed only with the [playbook commands](#personal-playbooks), and an ordinary memory can't take the place of a sensitive one. Sensitive ones are never in `related` or `others`. What a sensitive memory takes the place of is part of what the user is shown and says yes to.

Where two memories still disagree, one with a last day counts while it holds, and otherwise the one saved last. Lists and routines say so and carry the days, and what the user says in the chat comes before all of them.

## Memories That Start Later

`I'm in the office every day from 1 February` changes nothing before February. Such a memory carries `from`, its first day:

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"work","key":"office","value":"in the office every day","from":"2027-02-01","sensitivity":"low"}
JSON
```

Until then it stands beside what holds now, which ends by itself the day before. When a text sounds as if it starts later and comes without a first day, the store asks for it; `"from": "none"` says that it holds already. The weekly plan goes by the memories that hold in the week it plans.

## Temporary Memories

Some things hold only for a while: `away for work until 9 January`, `ingen mjölk den här veckan`. Such a memory carries `until`, its last day in the user's time zone:

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"schedule","key":"away","value":"away for work","until":"2027-01-09","sensitivity":"low"}
JSON
```

The assistant works the date out. When a text sounds temporary and comes without one, nothing is stored yet and the store asks for it (`scripts/lib/memory-time.mjs` reads English, Swedish and Finnish for that); `"until": "none"` says that it is meant to last. It asks in the same way when a temporary memory is changed without a last day, so an addition to this week's note doesn't make it a lasting one.

After its last day nothing uses the memory any more: not lists, not routines, not the weekly plan. It is not deleted. `list --all` still shows it, marked `over`, until the user asks to forget it.

A temporary memory never replaces a lasting one. This week's `food/breakfast` stands beside the usual one, counts while it holds, and then the usual one counts again. No write changes a memory that is over. For a sensitive memory the user's yes covers the days it holds too.

Memories saved before they could have a last day are read as they are, and never rewritten for it. One whose text names a date later than the day it was saved (`dentist, 2026-06-03`) ends after that date, unless it says that something starts or comes back then. One that sounds temporary without such a date still holds, and routines see the day it was saved next to it, so an old `this week` can't pass for the current one.

## A File That Can't Be Read

If the file is cut off, empty or damaged, or in a format this version doesn't know, nothing in it is changed: every memory and playbook command says what is wrong. Routines and the weekly plan go on without it and tell the user. Repair the JSON by hand, or put the file back from a backup.

## Sensitive Memories

Sensitive is whatever says or hints at health, private finances, account and identity numbers, feelings, or another private matter, of the user or anyone else. Two parties judge that, and either is enough:

- The assistant marks it. It understands hints that no list of words does (`Jobbar halvtid till april`), so it has to say `low` or `sensitive` for every memory.
- The store reads the text itself, in English, Swedish and Finnish (`scripts/lib/memory-guard.mjs`), and asks when in doubt, also when the assistant said `low`. Anything filed under `health` that isn't about training counts as sensitive.

Such a memory is stored only after the user's plain yes to exactly what they were shown. The first `remember` stores nothing and returns `approval_required` with the text to show and a `proposal`. After the yes, the same command carries the reply and that proposal:

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"health","key":"injury","value":"knee pain after running","sensitivity":"sensitive","replyText":"ok","proposal":"PROPOSAL_ID"}
JSON
```

The yes counts for that entry only, for a day, and only while the saved entry is still the one they saw and nothing else was asked after it ([which question a yes answers](../security/approval-model.md#which-question-a-yes-answers)). `--dry-run` shows the same without storing anything. `--approved` alone no longer stores anything.

A sensitive memory stays sensitive. An update, another spelling of its key, the same key in another category, or a text that carries its words along needs the same yes and is stored as sensitive. Only a key that many subjects share, such as `note` or `morning`, says nothing about another category: `food/morning` is its own memory next to a sensitive `health/morning`, and is judged by its own text. Code that writes to the store directly is held to the same rule. The one way to make it ordinary is `unprotect`, which asks for a yes to that alone:

```bash
npm run memory -- unprotect --id MEMORY_ID
```

Lists, routines and scheduled runs leave sensitive memories out. The weekly plan uses the foods they rule out and nothing else of them ([Foods To Leave Out](#foods-to-leave-out)). An entry whose class is missing or unknown counts as sensitive.

Never stored, even after a yes: passwords, codes and keys, and judgements of the user (`I always choke under pressure`), for which Hilla offers a routine instead.

## Foods To Leave Out

The weekly plan's dishes go by memories too. What a memory rules out stands in `avoid`: a kind of food the planner knows (`gluten`, `dairy`, `nuts`, `meat`), a single food by its names in recipes, `other` for what no list of ingredients shows, or `none`:

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"food","key":"dislikes","value":"no pork or mushrooms","avoid":["pork",{"en":["mushroom"],"sv":["champinjon","champinjoner","svamp"],"fi":["herkkusieni","herkkusieniä"]}],"sensitivity":"low"}
JSON
```

The assistant fills it in, since it knows what someone with coeliac disease can't eat. The store asks for it when a memory is about food, or filed under `health` (`scripts/lib/food-limits.mjs`). It is part of what the user says yes to, and a later change that doesn't mention it never drops it.

- An ordinary dislike works like `No mushrooms` said for that week: the plan can name it, and `Allow mushrooms` lifts it for the week.
- A food that a sensitive memory names stays private. The planner reads only `avoid`, and only to find the dishes that don't fit. No plan, message or log says which food it is or why. A dish the user asks for that has it isn't planned, and the plan says that much. If they want it anyway, they get it, for that plan.
- The planner compares names of ingredients, so a plan that leaves something out for a sensitive memory reminds the user to check the labels. When it can't check everything, it says that instead: for `other`, for a memory from before `avoid` that is about food, and when the memories can't be read. Saving such an older memory again asks for its foods.

A plan that is already made keeps its dishes, and Hilla offers to change one that is still open. The next change to such a plan, whatever it is about, also replaces a dish with a food that a sensitive memory rules out.

## Categories

- `food`
- `health`
- `schedule`
- `tone`
- `golf`
- `work`
- `sleep`
- `admin`
- `general`

## Coaching Playbook

On-demand coaching reuses this store for routines the user sets explicitly, one entry each:

- `golf/cue-word`, `golf/bad-shot-reset`, `golf/pre-round-routine`
- `work/deep-work-block`, `work/reset-routine`
- `sleep/target-wake-time`, `sleep/wind-down-routine`

```bash
npm run memory -- remember --json-stdin <<'JSON'
{"category":"golf","key":"cue-word","value":"commit","sensitivity":"low"}
JSON
npm run memory -- list --category golf
```

An entry is stored when the user asks to remember or save a routine, says to use it from now on, or states it as their standing routine in its own message. A routine mentioned in passing is offered first. Coaching never infers or silently stores personality traits, weaknesses, mental-health labels, moods, conclusions drawn from frustrated messages, or diagnoses. If the user asks to remember a judgement about themselves, such as `I always choke under pressure`, Hilla offers to save a matching routine instead. Health or mental-health details are sensitive memory and need Telegram approval.

## Personal Playbooks

A routine with steps is a playbook: a name, a domain (`golf`, `work`, `sleep`, or `general`), a trigger that names a situation, one to eight short steps, and an optional cue. It is an ordinary entry in this store. The key is a slug of the name, `value` is a readable one-line rendering, and a `playbook` field holds the structure, so `memory -- list`, `forget`, and the routines see it like any other entry. A routine saved as plain text through the memory command still reads as a playbook and becomes structured on its first change.

```bash
npm run --silent playbook -- list --domain golf
npm run --silent playbook -- show --name 'bad-shot reset'
npm run --silent playbook -- guide
```

`save` and `update` read JSON through a quoted heredoc and require the user's exact words as `replyText`: an explicit request, a standing-routine statement, or a plain yes to exactly what Hilla showed. Without `replyText` they only return the proposal to show, with an id in `proposal`; a plain yes counts when it comes back with that id within a day, for the same routine, content and saved state. A remark such as `That reset worked really well today` saves nothing, and neither does a no, an "if", a "later" or a joke, in English, Swedish, Finnish or a mix. Updates make one change to one exact playbook, and an unclear routine or step returns a question instead of a guess. The helper refuses trait, feeling, and judgement statements and health details. A debrief lesson is saved only after the user says yes.

## Safety Rules

The assistant should not silently remember everything. Low-risk preferences can be stored when the user explicitly asks. Inferred preferences should be proposed first. Sensitive memories require Telegram approval before storage.

The user can ask:

- "What do you remember about me?"
- "Forget that."
- "Forget memory MEMORY_ID."
- "Remember that I prefer concise Telegram messages."
