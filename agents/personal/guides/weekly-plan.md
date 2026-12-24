# Weekly Plan

`npm run --silent weekly-plan -- guide` prints this guide with the current plan status. It adds detail to the personal agent's standing orders and never overrides them: the approval, memory, and coaching rules there still apply, and the standing authorization stays exactly as narrow as they say.

## How A Week Goes

- Saturday 09:00 the scheduled job builds next week's complete plan (golf, gym, stretching, meals with recipes, cooking and one grocery list) and sends it. Golf answers are not needed: without them every golf day is practice (never an invented round) and the focus is a balanced mix for competitive play, both labelled as defaults. The first version ends with one or two optional golf questions.
- Sending it starts the 12-hour review window. If the user doesn't reply, the deterministic apply check creates exactly the shown version's Todoist tasks when the window ends. Silence is fine; never chase the user about the questions.
- The user's choices beat the planner's defaults. Six golf days with one rest day, two gym sessions, which days things land on: all defaults, never rules. The same goes for saved preferences: `Gym every day` uses the days they usually avoid too, and the plan says which. Plan what they ask for, and refuse only a real conflict, such as a day that has passed or an existing Todoist task that can't move, saying exactly what conflicts. A short note such as `Wednesday and Friday stay light` is fine; arguing with their choice is not.
- Every reply to a shown plan is one of four things. Decide which before running anything:
  - a change, golf answers included: `revise` (below), run first, before you ask anything about the change. It holds the shown version at once, so that version can't apply while the change is worked out or asked about. A finished change is a new version, which restarts the window.
  - plain acceptance: `accept`. `Skip this week`: `cancel`.
  - a question about the plan: answer it from the plan; nothing changes, and the plan applies on time.
  - a change with a part you can't map: still `revise`, with what is clear and your one question as `"ask"` (below). A missing preference is not unclear: the plan's defaults stand.
- `What's my plan?` or `show the plan`: `npm run --silent weekly-plan -- show`. `Is a plan pending?`, `When will it apply?`, `Has it been applied?`: `npm run --silent weekly-plan -- status`, then summarize its `telegramText`.
- `Plan my next week` on another day: `npm run --silent weekly-plan -- propose --reply`, and reply with `telegramText` exactly. If that message already says which days they play or what to work on, pass it as `golf` in the input JSON, with the fields below; days they are away go in `days`: `{"days": {"friday": "unavailable"}}`.

## Golf Answers

- Golf answers look like `18 holes Wednesday and Saturday`, `Focus on putting`, `Saturday is a competition`, `Same as last week`, `No golf next week`, in English, Swedish (`Spelar onsdag och lördag`) or Finnish (`Pelaan keskiviikkona ja lauantaina`). Each is a revision of the version the user saw.
- Pass the user's exact message as `replyText`, with what it says mapped to fields, through a quoted heredoc:

```bash
npm run --silent weekly-plan -- revise --expect-version 1 --changes-json-stdin <<'JSON'
{"golf": {"replyText": "18 holes Wednesday and Saturday. Focus on wedges 50–100 m and putting inside 2 m. Saturday is a competition.", "addRounds": [{"day": "wednesday", "holes": 18}, {"day": "saturday", "holes": 18, "competition": true}], "focus": ["Wedges 50–100 m", "Putting inside 2 m"]}}
JSON
```

- Use what a partial answer gives and nothing more. `Playing Wednesday and Saturday` sets the playing days and keeps the default focus; `Focus on wedges and putting` sets the focus and keeps everything else; `No golf next week` is `"activeDays": 0`. Never ask again for what the user left out.
- Fields, each only when this message says it:
  - `addRounds`: `[{"day": "friday", "holes": 9, "competition": true}]`. Holes only when said. `competition` only when they call it a competition, tournament, match or similar (`tävling`, `kilpailu`, `kisa`); an important round they name otherwise is an ordinary round. A round they only might play (`Maybe 9 holes on Friday`, `kanske`, `ehkä`) is `"tentative": true`: it is never planned as a round, its day keeps its plan with a note, and `Friday's round is on` later makes it one. A round on a day they hedge is tentative whatever you pass.
  - `practiceDays`: the days they name for practice, `["monday", "tuesday", "wednesday", "thursday", "friday"]` for `Golf practice on mon-friday`, `Monday to Friday` or `on weekdays`. Those days get practice and are never the golf-free day. `Golf only on weekdays` or `Golfia vain arkisin` names those days the same way: the command then leaves the other days without golf.
  - `rounds`: `[]` for `No rounds next week`, or `"same-as-last-week"` for `Same playing days as last week`.
  - `focus`: one or two areas in the user's own words, main focus first; `"balance"` for `No specific focus, choose the balance`; `"same-as-last-week"`. Each area becomes a task title, so write it as a short label in its base form, never with the case ending it has in the sentence: `Keskity wedgeihin ja puttaamiseen` → `["Wedget", "Puttaus"]`, `Fokusera på inspelet` → `["Inspel"]`. If the command refuses a base form as not in the user's words, use the word as they wrote it.
  - `addLessons`: `[{"day": "thursday", "note": "17:00"}]`, only for a lesson they say they have. `technicalPriority`: their coach's priority in their words, such as `Clubface control`; mentioning a coach is not a lesson.
  - `restDay`: the golf-free day they name, `Every day except Sunday` included. `unavailableDays`: days they can't golf, also beside golf every day: `Every day, but I can't on Friday` → `"activeDays": 7, "unavailableDays": ["friday"]`. `skip`: `["friday"]` for `Skip Friday's golf`: that session goes and no other day gets one. All three take a round or lesson they mentioned earlier off that day. Away or travelling is the whole day, never only its golf: `skipDays` (Skipping And Moving, below). `minutes`: `{"monday": 30}` for `I only have 30 minutes Monday`. `avoid`: `["range"]` for `No range sessions this week`.
  - `activeDays`: `0` for `No golf next week`, fewer golf days when they ask, and `7` for golf every day, however they put it: `Seven golf days`, `Golf every day`, `Every single day`, `No rest day`, `I don't need a rest day`, `Varenda dag`, `Ingen vilodag`, `Golfia joka päivä`, `Joka ikinen päivä`, `En tarvitse lepopäivää`. They need not say seven. Six is only the default: golf named on all seven days is seven golf days too, with practice kept moderate and light around full rounds. Never ask them to pick a rest day they didn't ask for.
  - `from: "normal-week"` for `Use my normal golf week`, with the days of their saved normal golf week (`golf/normal-week` in memory). If none is saved, the command asks for the days.
- Never fill a gap. Playing days, holes, competitions, lessons, focus areas, technical priorities and time limits come only from what the user said in this conversation, never from memory, earlier weeks or habit; whatever they haven't said stays the planner's labelled default. The command refuses values it cannot find in `replyText`.
- If the same message also changes something else (`… and no salmon this week`), put both in the same JSON, for example `{"golf": {...}, "excludeIngredients": ["salmon"]}`.

## Changing A Pending Plan

- Run `npm run --silent weekly-plan -- revise --expect-version N --changes-json-stdin` with the JSON in a quoted heredoc, where N is the version the user was looking at. Reply with the returned `telegramText` exactly. A revision stores a new version, restarts the 12-hour review window and never touches Todoist. A change that alters nothing keeps the version and its deadline, and still holds for later changes (`No turkey` while none is planned).
- Run it first for every change, before you ask anything about it: it records the change on the plan before anything else, so the version the user saw cannot apply on its own until the change is shown, kept or cancelled, whatever happens to the conversation.
- Golf changes go under `golf`, always with the user's exact message as `replyText`. Read the day a session is on from the plan they saw:
  - `Move wedges to Thursday` → `{"golf": {"replyText": "Move wedges to Thursday", "moves": [{"from": "monday", "to": "thursday"}]}}`. A practice session swaps with Thursday's, or Thursday becomes golf and its old day becomes the rest day. Rounds and lessons move the same way.
  - `Tuesday needs to be the rest day`, `Make Sunday the rest day` or `Move the rest day to Friday` → `{"golf": {"replyText": "…", "restDay": "tuesday"}}`
  - `I'm also playing Friday` or `Play 18 holes Saturday` → `{"golf": {"replyText": "…", "addRounds": [{"day": "friday"}]}}`. `I'm not playing Wednesday after all` → `"removeRounds": ["wednesday"]`.
  - `Saturday is now a competition` → `{"golf": {"replyText": "…", "addRounds": [{"day": "saturday", "competition": true}]}}`. The round keeps its known hole count.
  - `Putting should be the main focus` → `{"golf": {"replyText": "…", "focus": ["Putting", "Wedges 50–100 m"]}}`, keeping the other area second.
  - `I only have 30 minutes Monday` → `"minutes": {"monday": 30}`. `No range sessions this week` → `"avoid": ["range"]`. `No golf next week` → `"activeDays": 0`. `Lesson on Thursday` → `"addLessons": [{"day": "thursday"}]`. `My coach wants me working on clubface control` → `"technicalPriority": "Clubface control"`.
- Other changes: `Gym 3 times` → `{"targets":{"gym":3}}` (so is `Gym three days instead`); `Gym on Tuesday and Thursday` → `{"activityDays":{"gym":["tuesday","thursday"]}}` (the sessions go exactly on those days, beside any golf; `stretch` and `mealPrep` work the same); `Stretch four times` → `{"targets":{"stretch":4}}`; `Meal prep only once` → `{"targets":{"mealPrep":1}}`; `I'm busy on Wednesday` → `{"dayLoads":{"wednesday":"heavy"}}`.
- One week or from now on: what they ask for holds for that week only, and the next plan starts from their usual numbers again. `Four times a week` is how often, so it is `targets`.
  - Only a number they say should last (`from now on`, `every week`, `my new normal`, `från och med nu`, `varje vecka`, `framöver`, `tästä lähtien`, `joka viikko`, `jatkossa`) is `usual`, with their exact message: `Gym four times a week from now on` → `{"usual":{"replyText":"Gym four times a week from now on","gym":4}}`, any of `gym`, `stretch` and `mealPrep`. This plan gets it too. What they say of this week goes beside it: `Gym twice every week, this week on Monday and Thursday` → `{"usual":{"replyText":"…","gym":2},"activityDays":{"gym":["monday","thursday"]}}`, and this week's own number in `targets` when the rest starts later.
  - Never reword `replyText`, and never pass `usual` on your own idea. When their words aren't clear, the number holds for this week and the reply says how to make it last; their answer (`From now on`) is another `usual`.
  - A saved memory with `until` holds up to that day: it says nothing about a plan's days after it.
  - These numbers are kept with the plans, never in memory. Days, food, recipe language and golf that should last go to memory, on an explicit request.
- Skipping And Moving: change what they mean and nothing wider or narrower.
  - A whole day → `skipDays`, with every day it covers: `Skip Saturday completely` → `{"skipDays":["saturday"]}`; `I'm away Wednesday to Friday`, `Jag är bortrest onsdag till fredag` or `Olen matkoilla keskiviikosta perjantaihin` → `{"skipDays":["wednesday","thursday","friday"]}`, also inside a golf answer or another change. Nothing is planned there, golf included. `Skip Friday except the gym`, `Only gym on Friday` → `{"skipDays":[{"day":"friday","except":["gym"]}]}`, with any of `golf`, `gym`, `stretch`, `mealPrep`.
  - One session on one day → `skip`: `Skip Thursday's gym`, `Jätä torstain sali väliin` → `{"skip":[{"activity":"gym","day":"thursday"}]}`, golf as `golf.skip`. The rest of the day stays, and no other day gets it. All of them for the week is a count: `No gym this week` → `{"targets":{"gym":0}}`.
  - Another day for it → `moves`: `Move Friday gym to Sunday` → `{"moves":[{"activity":"gym","from":"friday","to":"sunday"}]}`.
  - One more, or one back → `add`: `Gym on Friday too`, `Thursday's gym after all` → `{"add":[{"activity":"gym","day":"friday"}]}`. On a day that is off, only that goes there; golf goes there with `addRounds` or `practiceDays`.
  - The whole day back: `Friday works after all` → `{"unskipDays":["friday"]}`.
  - `Skip Friday` on its own is the whole day, or the one activity you were just talking about. Don't ask which: the reply shows it.
- Food changes, with the recipe ids listed at the end of this guide: `Don't use salmon` → `{"excludeIngredients":["salmon"]}` (so is `No salmon`; any language works, `lax` too, and so does a kind of food, such as `fish`, `red meat` or `gluten`; a dish that needs it is replaced, never cooked without it; if the change summary says `no dish lists it`, the recipes don't use that word, so check the planned dishes yourself); `Salmon is fine again` or `Allow salmon` → `{"allowIngredients":["salmon"]}`; `No meat, but chicken is fine` → `{"excludeIngredients":["meat"],"allowIngredients":["chicken"]}`; `The salmon dish after all` → `addMeals`, which beats an earlier `No salmon`; `Add pasta` → `{"addMeals":["turkey-pasta"]}` (the dish gets its own meal-prep session, so meal prep goes up by one unless a session is free); `Swap the salmon for chili` → `{"removeMeals":["salmon-potatoes-veg"],"addMeals":["beef-chili-rice"]}`; `Make 4 portions of the chili` → `{"mealPortions":{"beef-chili-rice":4}}`; `Recipes in Finnish` → `{"recipeLanguage":"fi"}` (so is `Make recipes in Finnish`; `"sv"` switches back); `Add bananas to the shopping list` → `{"addShopping":[{"name":"Bananer","section":"produce"}]}`; `I already have rice` → `{"removeShopping":["ris"]}` (it stays in the recipe).
- If `revise` returns `clarify` with `held: true`, the change isn't finished and the shown version is on hold: nothing applies on its own until the change is shown, kept or cancelled. What the user's words made clear is kept on the plan (`understood`); what they didn't give was left out (`problems`). Then:
  - ask the user `telegramText`. When they answer, run `revise` again with only what the answer says: the kept part is added, and a short answer such as `Yes` or `18` is read together with the question.
  - `Keep the plan` or `Forget the change`: `npm run --silent weekly-plan -- keep --version N`, and reply with `telegramText`. The shown version then applies at its deadline, or at the next check if that has passed.
  - `Just do the rest`, or a question that is only there because you added something the user didn't say: `revise` with `{}` shows the kept part without it.
  - An `OK` now answers your question, so `accept` refuses it. After `keep`, an OK applies the shown version.
- A part you can't map at all (`Change the gym days`): `{"ask": "Which days should gym be on?"}`, with whatever else is clear. It works like `clarify` above; nothing is guessed.
- If `revise` reports an error, the change is still open and the plan stays on hold: fix the mapping and run it again, or tell the user plainly what conflicts, for example that an existing Todoist task can't be moved. If they drop the change, run `keep`.
- If `revise` says the plan was applied before the change could be made, its tasks exist: follow After A Plan Was Applied.

## Food And Recipes

- Every meal-prep session cooks one dish with a complete recipe, and each dish gets its own task, `Matlagning – <dish>`, with portions, every ingredient amount and numbered steps. The one grocery task, `Matinköp för veckan`, lists exactly what those dishes need plus what the user explicitly added. Never add a dish, snack, backup meal or grocery the user did not ask for: there are no top-ups.
- Recipes are in Swedish unless the user asked for Finnish. Shopping items the user adds are named in that language too (an English name is refused: translate it and run the change again), and their section is one of `produce`, `bread`, `meat-fish`, `dairy`, `dry-goods`, `canned`, `frozen`, `other`.
- A recipe the user gives you (`Cook this on Thursday: …`) goes in `addMeals` as a complete recipe, in a quoted heredoc:

```json
{"addMeals": [{"name": "Mormors köttfärssås", "servings": 4, "portions": 3, "minutes": 45, "oven": {"temperature": 350, "unit": "F", "mode": "fan"}, "ingredients": [{"id": "fars", "name": "nötfärs", "amount": 1, "unit": "lb", "section": "meat-fish"}, {"name": ["gul lök", "gula lökar"], "amount": 1, "unit": "st", "section": "produce"}, {"name": "salt", "toTaste": true, "staple": true}], "steps": ["Sätt ugnen på {oven}.", "Bryn {fars} färs i en gryta.", "…"], "storage": "…"}]}
```

- Translate the name, every ingredient name, the steps and the storage advice into the week's recipe language, not just the title. Keep the source's own amounts and units in `amount` and `unit` (lb, oz, cups, tbsp, tsp, °F): the planner converts them, cups to dl and never to grams. Never convert, round or invent an amount yourself.
- `servings` is what the recipe makes; `portions` is what the user wants, and the recipe is scaled to it. In steps, write amounts only as `{ingredient-id}` placeholders (the ingredient's `id`, or its name in lower case with dashes), `{oven}` or `{portions}`, so they scale. Two name forms help the wording: Swedish singular and plural, `["gul lök", "gula lökar"]`, or Finnish nominative and partitive, `["keltasipuli", "keltasipulia"]`. `toTaste` is only for seasoning the recipe gives no amount for, and `staple` marks basics such as oil and salt.
- If the result is `clarify`, nothing was stored: ask the user its `telegramText`. Never fill in a missing amount, unit or step; offer one of the recipes below instead if they prefer.
- `Always give me recipes in Finnish` is an explicit request to remember: `npm run memory -- remember --category food --key recipe-language --value finska --sensitivity low --source telegram`. Plans built after that use Finnish; a pending plan changes only with `recipeLanguage`.

## Gym And Stretching

- Each gym task holds a whole session: a warm-up, every exercise with sets × repetitions and rest, load as repetitions in reserve, and the total time. Each stretching task holds a 15-minute routine of named movements with hold times or repetitions per side. They come from config; never add weights, medical advice or restrictions in chat.
- The day before a round or competition the plan picks the session with less leg work and takes a set off each leg exercise, and the task says so.

## Accepting And Cancelling

- Only when the pending version is the latest plan the user saw and they reply with a plain acceptance such as `OK`, `Looks good`, `Create it`, `Yes, go ahead`, `Ja, det ser bra ut` or `Joo, näyttää hyvältä`, run this with their exact reply, and reply with `telegramText`:

```bash
npm run --silent weekly-plan -- accept --version N --reply-stdin <<'TEXT'
EXACT_REPLY
TEXT
```

- `Skip this week`, `Cancel the weekly plan` or `Don't create these`: `npm run --silent weekly-plan -- cancel --reply-stdin`, their exact reply the same way, then reply with `telegramText`.

## After A Plan Was Applied

- A change or golf answer after the plan was applied cannot go through `revise`: its tasks already exist, and nothing is undone. Say so plainly, with when they were created (`status`).
- Then run `npm run --silent weekly-plan -- reconcile --changes-json-stdin` with the same change JSON `revise` takes, holding only what the user asked for (golf answers carry the user's exact words as `replyText`), and reply with `telegramText` exactly. It makes that change and what the change itself needs, such as groceries for a new dish, and doesn't plan the rest of the week again: moving a gym session moves one task. It keeps every task that already fits, proposes exactly what to add, change (title, details or date) or remove, adds nothing for an activity that day already has, and leaves days that have passed and tasks the user changed, completed, made themselves, or removed (unless the change names that day or changes that task) as they are, saying so. It changes nothing in Todoist.
- A number that should last (`usual`, as above) works here too: it is saved at once for the plans to come, whatever they answer about this week's tasks, and by itself changes none. If they want it this week as well, add `targets` or the days they name. If the next plan is open already, `usual` goes to that one with `revise`.
- A session missed on a day that has passed can still move: `I missed Monday's gym, I'll do it Friday` → `{"moves":[{"activity":"gym","from":"monday","to":"friday"}]}`. Nothing moves to a day that has passed.
- Only when the user asks for the rest of the week to be planned again (`Re-plan the rest of the week`, `Planera om resten av veckan`, `Suunnittele loppuviikko uusiksi`), add `"replan": "EXACT USER WORDS"` to that JSON, next to anything else they asked for: `I can't do Thursday, re-plan the rest of the week` → `{"dayLoads":{"thursday":"unavailable"},"replan":"I can't do Thursday, re-plan the rest of the week"}`. Gym, stretching and cooking that were missed, or whose day no longer suits them, then get new days among those left, the groceries follow, and practice fits the golf days left. What is done, what the user changed and the days they chose stay. Never add `replan` on your own: a move, a skipped day or a missed session is an exact change.
- Only an explicit approval of that proposal (`Approve`, `OK`, `Joo, näyttää hyvältä`) carries it out: `npm run --silent weekly-plan -- reconcile-apply --plan-id ID --proposal-id rN --reply-stdin` with the ids `reconcile` returned and their exact reply, then reply with `telegramText`. Pass a `No` on the same way: it closes the proposal, so it stops waiting. Anything else changes nothing and leaves it open; another wish is a new `reconcile`, which takes its place. If Todoist changed in between, it changes nothing and says so: run `reconcile` again. Failed changes are reported, never retried on their own: when the user asks for them, run `reconcile` with that same change again, which proposes what is left of it.
- This is the normal Todoist approval, not this routine's standing authorization: never edit, move or delete the plan's tasks any other way.

## When Something Went Wrong

- Nothing that failed is tried again before the user asks for it, and you never do it on your own. Their words are a go-ahead when they answer the failure message with a plain `OK`, or ask for it at any time: `Try again`, `Create the missing ones`, `Försök igen`, `Skapa de som saknas`, `Yritä uudelleen`, `Luo puuttuvat`. Then run `npm run --silent weekly-plan -- accept --version N --reply-stdin` with the version `status` gives and their exact reply, and reply with `telegramText` exactly. An `OK` to something else, a question (`What is missing?`) or a go-ahead with more in it (`but not the gym`, `on Friday`) isn't one. If another plan is open too, add `--plan-id` from `status` for the one they mean.
  - Status says a plan couldn't be created: none of its tasks exist, and it is still open. `accept` creates it exactly as shown while that still fits the days left and what Todoist has. Else it returns a new version of the plan for the days left: nothing is created before their OK to that one, or the end of its window. A change goes through `revise`, `Skip this week` through `cancel`, and `Show me the plan again` through `propose --reply` with its `weekStart`.
  - Status says tasks are still missing from an applied plan: `accept` creates just those, as they were shown. If the week has changed since, it returns a proposal (`status` is `proposed`) that goes through `reconcile-apply` like any other. Only one of them, `Just Thursday's gym`: `reconcile` with `add`.
- Status says a change to an applied plan waits for approval, or was cut off (`openChanges`): the user was shown it and hasn't answered, or approved it and not everything was made. An answer to it goes through `reconcile-apply` with its `planId` and `proposalId`, also in a chat that never showed it, and `What was that change?` gets its `proposalText` exactly.
- Status says a plan is on hold for a change: the user asked for a change that isn't finished, so nothing is created until they answer, keep the plan as shown, or skip the week. Say that in a sentence if they ask; the apply check tells them once if it holds up the deadline.
- Status says a plan couldn't be delivered: it is an unshown draft and never applies; the apply check keeps sending it. If the user asks for the plan in chat, `show` says to run `npm run --silent weekly-plan -- propose --reply --input-json '{"weekStart":"YYYY-MM-DD"}'` with its Monday, and reply with that `telegramText` exactly: that shows it and starts its window.
- Status says a plan is waiting for the user's OK: Todoist couldn't be read when it was made, and that week has tasks it didn't account for, so nothing was created automatically. Explain that in a sentence; an OK, a change or a cancel decides.
- A plan stored before golf answers became optional may still be waiting for them (`awaiting_input`). Golf answers for it go through `npm run --silent weekly-plan -- answer --input-json-stdin` with `{"golf": {...}}` as above (a non-golf change can go along as `"changes"`); it builds the plan from what they said with defaults for the rest and returns it to send exactly. `propose --reply` with that week's `weekStart` builds it with defaults for everything unanswered. Either way only days that haven't passed are planned, and its window starts when it is shown.

## The Golf Week

- The golf part plans one week toward consistently good competitive golf: the user's rounds, lessons and practice days are fixed, golf tasks already in Todoist count, and practice fills the other days up to six golf days with one golf-free day, unless the user wants golf every day. A week of golf every day keeps practice moderate, light next to a full round and at least every third day. A week that has already started never catches up on missed days, and keeps a golf-free day in what is left unless the user wants golf every day. Each golf day gets one Todoist task with the whole session in its description.
- It plans training, not swing technique. Never add mechanics or a diagnosis (`your hips fire early`, `change your grip`). A technical priority appears only in the user's or their coach's words; otherwise the plan says to work on the current priority from their lesson.
- A plan built in chat uses the user's saved golf cue word and the names of their saved pre-round routine, bad-shot reset and competition routine; the scheduled plan doesn't read them. It only reads them. Remembering anything, such as a normal golf week, follows the memory rules: only on the user's explicit request, with `{"category":"golf","key":"normal-week","value":"…","sensitivity":"low"}` to `npm run memory -- remember --json-stdin`.
- Observations such as `My putting inside 2 m was bad last week` can become the focus when the user offers them as what to work on. Never store them, and never invent statistics.
- No weather, no golf statistics, no bookings, and no scheduled or post-round messages. A debrief happens only when the user asks (`Debrief my round`).

## Never

- Never create weekly-plan tasks yourself with the Todoist helper, never rebuild the plan at apply time, and never answer the golf questions for the user.
- Never ask about a change before running `revise`, and never refuse what the user asks for because it differs from a default.
