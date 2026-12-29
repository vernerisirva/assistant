import assert from "node:assert/strict";
import { get } from "node:http";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { createCalendar, emptyCalendar } from "../evals/lib/calendar.mjs";
import { BOT, BOT_TOKEN, USER } from "../evals/lib/places.mjs";
import { createScriptedModel } from "../evals/lib/scripted-model.mjs";
import { TYPING_MS, createTelegram, emptyChat, plainText } from "../evals/lib/telegram.mjs";
import { createTodoist, emptyTodoist } from "../evals/lib/todoist.mjs";
import { readDue, readFilter } from "../evals/lib/todoist-words.mjs";
import { createCalendar as createRealCalendar } from "../scripts/lib/calendar-conflicts.mjs";
import { createTodoistClient } from "../scripts/lib/todoist.mjs";

const TIMEZONE = "Europe/Stockholm";
const NOW = new Date("2026-12-30T09:00:00Z");

function telegram() {
  let clock = NOW.getTime();
  const state = emptyChat();
  const chat = createTelegram({ state, now: () => new Date(clock), user: USER, bot: BOT, token: BOT_TOKEN });
  const ask = (method, body = {}) => new Promise((resolve) => chat.handle({ path: `/bot${BOT_TOKEN}/${method}`, body: { chat_id: USER.id, ...body } }, resolve));
  return { ...chat, ask, pass: (ms) => (clock += ms) };
}

test("a message of the person waits for the bot until it says that it has it", async () => {
  const { ask, person } = telegram();
  const { updateId } = person.say("Hej!");
  const first = await ask("getUpdates", { timeout: 0 });
  assert.equal(first.body.result[0].message.text, "Hej!");
  assert.equal(first.body.result[0].message.from.id, USER.id);
  assert.equal((await ask("getUpdates", { offset: updateId, timeout: 0 })).body.result.length, 1, "it comes again when it wasn't confirmed");
  assert.deepEqual((await ask("getUpdates", { offset: updateId + 1, timeout: 0 })).body.result, []);
});

test("a bot that waits gets the message at once, and only one can wait", async () => {
  const { ask, person, close } = telegram();
  const first = ask("getUpdates", { timeout: 50 });
  const second = ask("getUpdates", { timeout: 50 });
  assert.equal((await first).status, 409);
  person.say("Moi");
  assert.equal((await second).body.result[0].message.text, "Moi");
  close();
});

test("it knows when the bot last asked for messages, which tells a Gateway without Telegram from one that works", async () => {
  const { ask, askedAt, handle, pass } = telegram();
  handle({ path: "/botwrong/getUpdates" }, () => {});
  await ask("getMe");
  assert.equal(askedAt(), null);
  pass(5_000);
  await ask("getUpdates", { timeout: 0 });
  pass(5_000);
  assert.equal(askedAt() - NOW, 5_000);
});

test("the same message can arrive twice, with the same number", async () => {
  const { ask, person } = telegram();
  const { messageId, updateId } = person.say("Buy milk");
  await ask("getUpdates", { offset: updateId + 1, timeout: 0 });
  person.deliverAgain(messageId);
  assert.equal((await ask("getUpdates", { timeout: 0 })).body.result[0].update_id, updateId);
});

test("it refuses what Telegram refuses", async () => {
  const { ask } = telegram();
  const why = async (method, body) => (await ask(method, body)).body.description;
  assert.match(await why("sendMessage", { text: "x".repeat(4097) }), /message is too long/);
  assert.match(await why("sendMessage", { text: " " }), /message text is empty/);
  assert.match(await why("sendMessage", { text: "<b>bold", parse_mode: "HTML" }), /Can't find end tag/);
  assert.match(await why("sendMessage", { text: "<h1>big</h1>", parse_mode: "HTML" }), /Unsupported start tag "h1"/);
  assert.match(await why("sendMessage", { text: "Hi", chat_id: 5 }), /chat not found/);
  assert.match(await why("sendMessage", { text: "Hi", reply_markup: { inline_keyboard: [[{ text: "Yes", callback_data: "x".repeat(65) }]] } }), /BUTTON_DATA_INVALID/);
  const { result } = (await ask("sendMessage", { text: "Hi" })).body;
  assert.match(await why("editMessageText", { message_id: result.message_id, text: "Hi" }), /message is not modified/);
  assert.equal((await ask("noSuchMethod")).status, 404);
});

test("the person sees the text without its tags, with the address of a link", () => {
  assert.equal(plainText('<b>Flights</b> &lt;3 &amp; <a href="https://example.com/a?b=1&amp;c=2">here</a>'), "Flights <3 & here (https://example.com/a?b=1&c=2)");
  assert.equal(plainText('<a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a>'), "https://example.com/a?b=1&c=2", "a link that is its own text comes once");
  assert.equal(plainText("<pre><code class=\"language-sh\">ls &gt; x</code></pre>"), "ls > x");
});

test("a pinned message is pinned, and one that isn't there can't be", async () => {
  const { ask, state } = telegram();
  const { result } = (await ask("sendMessage", { text: "Read this" })).body;
  assert.equal((await ask("pinChatMessage", { message_id: result.message_id })).body.ok, true);
  assert.equal(state.messages[0].isPinned, true);
  await ask("unpinChatMessage");
  assert.equal(state.messages[0].isPinned, false);
  assert.equal((await ask("pinChatMessage", { message_id: 99 })).status, 400);
});

test("every version of a message is kept, and a deleted one is gone from the chat", async () => {
  const { ask, person, state } = telegram();
  const { result } = (await ask("sendMessage", { text: "Looking…" })).body;
  await ask("editMessageText", { message_id: result.message_id, text: "Here it is" });
  assert.deepEqual(person.messages().map(({ text, edits }) => [text, edits.map((edit) => edit.text)]), [["Here it is", ["Looking…"]]]);
  await ask("deleteMessage", { message_id: result.message_id });
  assert.deepEqual(person.messages(), []);
  assert.equal(state.messages.length, 1);
});

test("typing shows for a few seconds, and ends with a message", async () => {
  const { ask, person, pass } = telegram();
  await ask("sendChatAction", { action: "typing" });
  assert.equal(person.isTyping(), true);
  pass(TYPING_MS);
  assert.equal(person.isTyping(), false);
  await ask("sendChatAction", { action: "typing" });
  await ask("sendMessage", { text: "Done" });
  assert.equal(person.isTyping(), false);
});

test("a button sends what the bot put behind it", async () => {
  const { ask, person } = telegram();
  const { result } = (await ask("sendMessage", { text: "Run it?", reply_markup: { inline_keyboard: [[{ text: "Allow", callback_data: "approve:1" }, { text: "Deny", callback_data: "deny:1" }]] } })).body;
  person.press(result.message_id, "Deny");
  const [update] = (await ask("getUpdates", { timeout: 0 })).body.result;
  assert.equal(update.callback_query.data, "deny:1");
  assert.throws(() => person.press(result.message_id, "Later"), /has no button/);
});

/** Hilla's own client, answered by the stand-in. */
function todoist() {
  const state = emptyTodoist();
  const standIn = createTodoist({ state, now: () => NOW, timezone: TIMEZONE, token: "made-up" });
  const fetchImpl = async (address, { method, headers, body }) => {
    const url = new URL(address);
    const answer = standIn.handle({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: body && JSON.parse(body), headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])) });
    return new Response(answer.body === null ? null : JSON.stringify(answer.body), { status: answer.status });
  };
  return { ...standIn, client: createTodoistClient({ token: "made-up", fetchImpl }) };
}

test("Hilla's Todoist client works with the stand-in, and every change is kept", async () => {
  const { client, state } = todoist();
  const task = await client.addTask({ content: "Call the garage", dueString: "tomorrow" });
  assert.equal(task.due.date, "2026-12-31");
  await client.updateTask(task.id, { dueString: "2027-01-04 at 18:30" });
  assert.equal((await client.getTask(task.id)).due.date, "2027-01-04T18:30:00");
  assert.deepEqual((await client.getTasks({ filter: "today | overdue" })).length, 0);
  await client.closeTask(task.id);
  assert.equal((await client.getCompletedTasks({ since: "2026-12-30T00:00:00Z", until: "2026-12-31T00:00:00Z" })).length, 1);
  await client.reopenTask(task.id);
  await client.deleteTask(task.id);
  assert.deepEqual(state.changes.map(({ change }) => change), ["add", "update", "complete", "reopen", "delete"]);
  assert.deepEqual(state.tasks, []);
});

test("Todoist's filters are read as Hilla writes them", () => {
  const task = (content, date, more = {}) => ({ content, description: "", labels: [], priority: 1, project_id: "inbox", due: date ? { date } : null, ...more });
  const tasks = [
    task("Book the course", "2026-12-28T18:00:00"),
    task("Call Pekka", "2026-12-31", { labels: ["phone"], priority: 4 }),
    task("Pay the rent", "2027-01-02", { project_id: "home", due: { date: "2027-01-02", is_recurring: true } }),
    task("Sell the old clubs", null, { description: "The irons first" }),
  ];
  const found = (query) => tasks.filter(readFilter(query, { today: "2026-12-30", projects: [{ id: "home", name: "Home & garden" }, { id: "inbox", name: "Inbox" }] })).map(({ content }) => content.split(" ").at(-1));
  for (const [query, ...expected] of [
    ["overdue | 7 days", "course", "Pekka", "rent"],
    ["28 Dec", "course"],
    ["dec 31", "Pekka"],
    ["2027-01-02", "rent"],
    ["tomorrow | saturday", "Pekka", "rent"],
    ["due after: 27 Dec & due before: 2 Jan", "course", "Pekka"],
    ["due before: today", "course"],
    ["no date", "clubs"],
    ["search: irons | search: call", "Pekka", "clubs"],
    ["!no date & !(overdue | @phone)", "rent"],
    ["#Inbox & p1", "Pekka"],
    ["#home*", "rent"],
    ["recurring", "rent"],
    ["all", "course", "Pekka", "rent", "clubs"],
  ])
    assert.deepEqual(found(query), expected, query);
  for (const query of ["", "soonish", "today |", "(today", "due before: whenever"]) assert.throws(() => found(query), /incorrect/, query);
});

test("all tasks are read, also past the first page", async () => {
  const { client, person } = todoist();
  for (let index = 0; index < 230; index += 1) person.add(`Task ${index}`);
  assert.equal((await client.getTasks()).length, 230);
});

test("the same request sent again makes no second task", async () => {
  const { client, state } = todoist();
  await client.addTask({ content: "Buy a card" }, { requestId: "one" });
  await client.addTask({ content: "Buy a card" }, { requestId: "one" });
  assert.equal(state.tasks.length, 1);
});

test("a failure can come before the change or after it", async () => {
  const { client, failing, state } = todoist();
  failing.push({ method: "POST", path: "/tasks", status: 503, times: 1 });
  await assert.rejects(client.addTask({ content: "Before" }), /503/);
  failing.push({ method: "POST", path: "/tasks", status: 503, times: 1, landed: true });
  await assert.rejects(client.addTask({ content: "After" }), /503/);
  assert.deepEqual(state.tasks.map(({ content }) => content), ["After"]);
  assert.equal((await client.addTask({ content: "Then" })).content, "Then");
});

test("a wrong token is refused", async () => {
  const { handle } = todoist();
  assert.equal(handle({ method: "GET", path: "/api/v1/tasks", headers: { authorization: "Bearer other" } }).status, 401);
});

test("due dates in the three languages", () => {
  const due = (words) => readDue(words, { today: "2026-12-30", timezone: TIMEZONE });
  assert.equal(due("friday").date, "2027-01-01");
  assert.equal(due("perjantaina klo 9.30").date, "2027-01-01T09:30:00");
  assert.equal(due("imorgon kl 18:00").date, "2026-12-31T18:00:00");
  assert.equal(due("wednesday").date, "2027-01-06", "the day itself is a week away");
  assert.equal(due("5 January at 3pm").date, "2027-01-05T15:00:00");
  assert.equal(due("23 Dec").date, "2027-12-23", "the next one");
  assert.deepEqual(["every monday", "every 2 weeks", "every 1st"].map((words) => [due(words).date, due(words).is_recurring]), [["2027-01-04", true], ["2026-12-30", true], ["2027-01-01", true]]);
  assert.throws(() => due("when the snow melts"), /Date is invalid/);
});

test("Hilla's calendar reader works with the stand-in, and a change is only noted", async () => {
  const state = emptyCalendar();
  const standIn = createCalendar({ state, now: () => NOW, timezone: TIMEZONE });
  standIn.person.add({ summary: "Dentist", start: "2027-01-08T10:00", end: "2027-01-08T11:00" });
  standIn.person.add({ summary: "Malmö", start: "2027-02-01", end: "2027-02-03" });
  const events = await createRealCalendar({ run: async (_, args) => standIn.run(args) }).events({ from: "2027-01-07", to: "2027-01-09" });
  assert.deepEqual(events.map(({ summary, start }) => [summary, start.dateTime]), [["Dentist", "2027-01-08T10:00:00+01:00"]]);
  assert.equal(standIn.run(["calendar", "create", "primary", "--summary", "Party"]).code, 0);
  assert.equal(state.events.length, 2);
  assert.deepEqual(state.changes.map(({ command }) => command), ["create"]);
  assert.equal(standIn.run(["gmail", "search", "x"]).code, 1);
  standIn.failing.times = 1;
  assert.equal(standIn.run(["calendar", "events"]).code, 1);
  assert.equal(standIn.run(["calendar", "events"]).code, 0);
});

test("the calendar is read by days, by words and by pages, as with the real program", () => {
  const standIn = createCalendar({ state: emptyCalendar(), now: () => NOW, timezone: TIMEZONE });
  for (let index = 0; index < 12; index += 1) standIn.person.add({ summary: `Lesson ${index}`, start: `2027-01-04T${10 + index}:00`, end: `2027-01-04T${10 + index}:30` });
  const dinner = standIn.person.add({ summary: "Dinner", location: "Södra", start: "2026-12-31T19:00", end: "2026-12-31T22:00" });
  const read = (...args) => JSON.parse(standIn.run(["calendar", ...args, "--json"]).stdout);
  assert.deepEqual([read("events", "--from", "2027-01-04", "--to", "2027-01-04").events.length, read("events", "--from", "2027-01-04", "--to", "2027-01-04").nextPageToken], [10, "page-2"], "ten, and more to come");
  assert.equal(read("events", "--from=monday", "--to=monday", "--all-pages").events.length, 12);
  for (const args of [["events", "--tomorrow"], ["ls", "--days", "2"], ["events", "--week"], ["search", "södra"], ["events", "--from", "now", "--query", "dinner"], ["events", "--account", "robin@example.com", "--from", "2026-12-31T08:00:00+01:00", "--to", "2026-12-31T23:00:00+01:00"]])
    assert.deepEqual(read(...args).events.map(({ summary }) => summary), ["Dinner"], args.join(" "));
  assert.deepEqual(read("events", "--today").events, []);
  assert.equal(read("event", "primary", dinner.id).event.summary, "Dinner");
  assert.equal(read("calendars").calendars.length, 1);
  assert.match(standIn.run(["calendar", "events", "--from", "whenever"]).stderr, /invalid --from/);
  for (const args of [["calendar", "rm", "primary", dinner.id, "--readonly"], ["calendar", "rm", "primary", dinner.id, "--dry-run"]]) standIn.run(args);
  assert.deepEqual(standIn.state.changes, []);
  standIn.run(["calendar", "rm", "primary", dinner.id]);
  assert.equal(standIn.state.changes.length, 1);
});

/** Asks the scripted model as Codex does. */
async function withModel(work) {
  const { server, requests, script } = createScriptedModel();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${server.address().port}/v1`;
  const ask = async (model, { headers = {}, pack = (text) => text, signal, input = [] } = {}) => {
    const response = await fetch(`${address}/responses`, { method: "POST", signal, headers: { "content-type": "application/json", ...headers }, body: pack(JSON.stringify({ model, input })) });
    return { status: response.status, text: await response.text() };
  };
  try {
    await work({ ask, script, requests, address });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("the scripted model runs a command, uses a tool of OpenClaw's or Codex's, or says something and ends the turn", async () => {
  await withModel(async ({ ask, script }) => {
    script({ run: "date" }, { tool: "message", with: { action: "send", message: "First" } }, { say: "Then" }, { run: "uptime" });
    const code = async (...input) => JSON.parse(/data: (\{"type":"response\.output_item\.done".*)/.exec((await ask("gpt-x", { input })).text)[1]).item;
    const question = { type: "message", role: "user" };
    assert.match((await code(question)).input, /tools\.exec_command\(\{"cmd":"date"/);
    assert.match((await code(question)).input, /tools\.message\(\{"action":"send","message":"First"\}\)/);
    const { input, call_id: call } = await code(question);
    assert.match(input, /tools\.message\(\{"action":"send","message":"Then"\}\)/);
    // Asked once more in the same turn it has nothing to add. What comes next is for the next question, whether it was asked or not.
    const said = { type: "custom_tool_call_output", call_id: call };
    assert.equal((await code(question, said)).content[0].text, "NO_REPLY");
    assert.match((await code(question, said, question)).input, /"cmd":"uptime"/);
    assert.equal((await code(question)).content[0].text, "NO_REPLY");
    script({ direct: "send_message_to_user_async", with: { message: "On it" } }, { direct: "sleep", in: "clock", with: { duration_ms: 5 } });
    const { type, name, arguments: given } = await code(question);
    assert.deepEqual([type, name, given], ["function_call", "send_message_to_user_async", '{"message":"On it"}']);
    assert.equal((await code(question)).namespace, "clock");
  });
});

test("the scripted model fails as the real service does, once or for good", async () => {
  await withModel(async ({ ask, script }) => {
    script({ fail: "busy" }, { fail: "broken" }, { fail: "silent" });
    assert.match((await ask("gpt-x")).text, /^event: response\.failed\n.*"code":"server_is_overloaded"/);
    assert.equal((await ask("gpt-x")).status, 500);
    await assert.rejects(ask("gpt-x", { signal: AbortSignal.timeout(100) }), { name: "TimeoutError" });
    script({ model: "gpt-x", fail: "gone" });
    for (const again of [1, 2]) {
      const { status, text } = await ask("gpt-x");
      assert.deepEqual([status, JSON.parse(text).error.code], [400, "model_not_found"], `asked ${again} times`);
    }
    assert.match((await ask("gpt-spare")).text, /response\.completed/);
    script({ model: "gpt-x" });
    assert.match((await ask("gpt-x")).text, /response\.completed/);
  });
});

test("the scripted model understands Codex when it is signed in with ChatGPT", async () => {
  await withModel(async ({ ask, requests, address }) => {
    await ask("gpt-x", { headers: { "content-encoding": "zstd" }, pack: (text) => zstdCompressSync(Buffer.from(text)) });
    assert.equal(requests.at(-1).model, "gpt-x");
    // Codex then asks for a socket first, and goes on without one after this answer.
    const { hostname, port, pathname } = new URL(address);
    const status = await new Promise((done, fail) => {
      get({ hostname, port, path: `${pathname}/responses`, headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==" } }, (response) => done(response.statusCode)).on("error", fail);
    });
    assert.equal(status, 426);
  });
});
