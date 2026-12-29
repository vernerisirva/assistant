/** The chat of the evaluation through Telegram's test servers, which are played here by a second stand-in with numbers of its own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOT, BOT_TOKEN, USER } from "../evals/lib/places.mjs";
import { createTelegram, emptyChat } from "../evals/lib/telegram.mjs";
import { meetBot } from "../evals/lib/telegram-relay.mjs";
import { createWorld } from "../evals/lib/world.mjs";

const TOKEN = "6000000001:a-token-that-only-this-test-knows-0000";
const ACCOUNT = { id: 5_000_000_001, first_name: "Robin" };
const THERE = { id: 6_000_000_001, first_name: "Hilla", username: "hilla_try_bot" };

/** Telegram's test servers. `asked` has every request. `broken` answers in their place while it says something: "gone" before they got it, "lost" after they did it. */
function testServers() {
  const there = createTelegram({ state: { ...emptyChat(), nextMessageId: 500, nextUpdateId: 9000 }, user: ACCOUNT, bot: THERE, token: TOKEN });
  const asked = [];
  const servers = {
    there,
    asked,
    broken: null,
    fetch: (address, { method, body, signal, redirect }) =>
      new Promise((resolve, reject) => {
        const { origin, pathname, search } = new URL(address);
        const [, token, name] = pathname.match(/^\/bot([^/]+)\/test\/([A-Za-z]+)$/) ?? [];
        asked.push({ origin, name, search, method, redirect, body: JSON.parse(body) });
        signal.addEventListener("abort", () => reject(signal.reason));
        const broken = servers.broken?.(name);
        if (broken === "gone") return reject(new TypeError(`fetch failed: ${address}`));
        const give = ({ status, body: answer }) => (broken === "lost" ? reject(new TypeError("fetch failed")) : resolve(new Response(JSON.stringify(answer), { status })));
        if (broken && broken !== "lost") return give(broken);
        void there.handle({ path: `/bot${token}/${name}`, body: JSON.parse(body) }, give);
      }),
  };
  return servers;
}

/** Waits for something that comes by itself, a second at the most. */
async function soon(look, what) {
  for (let tries = 0; tries < 200; tries += 1) {
    const found = look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return assert.fail(`It didn't come: ${what}`);
}

/** A world whose chat goes through the test servers. @param person the account's number, or null before it has said who it is */
async function world(t, { servers = testServers(), person = ACCOUNT.id, folder = mkdtempSync(join(tmpdir(), "hilla-relay-")) } = {}) {
  const log = [];
  const remembered = [];
  const known = { ...(await meetBot(TOKEN, { fetch: servers.fetch })), code: "c0de", person };
  const made = createWorld({ folder, timezone: "Europe/Stockholm", log: (entry) => log.push(entry), testBot: { known, remember: (now) => remembered.push({ ...now }), fetch: servers.fetch, pauseMs: 5 } });
  t.after(() => {
    made.relay.close();
    made.telegram.close();
    servers.there.close();
    rmSync(folder, { recursive: true, force: true });
  });
  /** One request of the twin's bot, with the numbers it knows. */
  const bot = (method, body = {}) => new Promise((resolve) => void made.telegram.handle({ path: `/bot${BOT_TOKEN}/${method}`, body }, resolve));
  const next = async (what = "an update") => {
    await soon(() => made.telegram.state.updates.length > 0, what);
    const { body } = await bot("getUpdates");
    await bot("getUpdates", { offset: body.result.at(-1).update_id + 1, timeout: 0 });
    return body.result;
  };
  return { ...made, servers, log, remembered, folder, bot, next, chat: () => made.telegram.person.messages() };
}

test("a conversation goes through the test servers, and the twin sees only its made-up person and bot", async (t) => {
  const { servers, bot, next, chat } = await world(t);
  const app = servers.there.person;
  assert.deepEqual((await bot("getMe")).body.result.username, BOT.username);

  const written = app.say("lägg till mjölk");
  const [update] = await next();
  assert.deepEqual([update.message.text, update.message.message_id, update.message.from.id, update.message.chat.id], ["lägg till mjölk", written.messageId, USER.id, USER.id]);

  const { body: sent } = await bot("sendMessage", { chat_id: String(USER.id), text: "<b>Klart.</b> Se <a href=\"https://example.com/a\">listan</a>.", parse_mode: "HTML", reply_parameters: { message_id: written.messageId, chat_id: USER.id }, reply_markup: { inline_keyboard: [[{ text: "Ångra", callback_data: "undo" }]] } });
  const shown = app.messages().at(-1);
  assert.deepEqual([sent.result.message_id, sent.result.chat.id, sent.result.from.username], [shown.id, USER.id, BOT.username], "Telegram's number, and the chat the twin knows");
  assert.equal(shown.replyTo, written.messageId);
  assert.deepEqual(servers.asked.findLast(({ name }) => name === "sendMessage").body.reply_parameters.chat_id, ACCOUNT.id);
  assert.deepEqual(chat().map(({ id, from, text }) => [id, from, text]), app.messages().map(({ id, from, text }) => [id, from, text]), "the record is what the app shows");

  app.press(shown.id, "Ångra");
  const [{ callback_query: press }] = await next("the press");
  assert.deepEqual([press.data, press.from.id, press.message.message_id], ["undo", USER.id, shown.id]);
  assert.equal((await bot("answerCallbackQuery", { callback_query_id: press.id })).status, 200);
  await bot("editMessageText", { chat_id: USER.id, message_id: shown.id, text: "Ångrat." });
  assert.deepEqual([app.messages().at(-1).text, chat().at(-1).text, chat().at(-1).buttons], ["Ångrat.", "Ångrat.", undefined]);
  await bot("deleteMessage", { chat_id: USER.id, message_id: shown.id });
  assert.deepEqual([app.messages().length, chat().length], [1, 1]);
  await bot("setMyCommands", { commands: [{ command: "new", description: "Begin again" }], scope: { type: "chat", chat_id: USER.id } });
  assert.deepEqual([servers.there.state.commands[0].command, servers.asked.at(-1).body.scope], ["new", { type: "chat", chat_id: ACCOUNT.id }]);
});

test("only the test servers are asked, and nothing says the token", async (t) => {
  const { servers, bot, log, folder, next, relay } = await world(t);
  servers.there.person.say("hej");
  await next();
  await bot("sendMessage", { chat_id: USER.id, text: "Hej!" });
  servers.broken = () => "gone";
  assert.equal((await bot("sendMessage", { chat_id: USER.id, text: "Hej igen!" })).status, 502);
  servers.there.person.say("är du där?");
  await soon(() => log.some(({ relay: what }) => what === "trouble"), "a note of the trouble");
  const check = await relay.check();
  assert.deepEqual([...new Set(servers.asked.map(({ origin, search, method, redirect }) => [origin, search, method, redirect].join(" ")))], ["https://api.telegram.org  POST error"]);
  assert.ok(servers.asked.every(({ name }) => name), "each at /bot…/test/…");
  for (const text of [JSON.stringify(log), JSON.stringify(check), readFileSync(join(folder, "telegram.json"), "utf8")]) assert.doesNotMatch(text, /a-token-that-only-this-test-knows/);

  for (const wrong of ["", "no token", `${TOKEN}/../getMe`, `${TOKEN}?x=`, "1:short", undefined]) {
    const before = servers.asked.length;
    await assert.rejects(meetBot(wrong, { fetch: servers.fetch }), { message: "That isn't the token of a bot." });
    assert.equal(servers.asked.length, before, String(wrong));
  }
  servers.broken = null;
  await assert.rejects(meetBot("6000000009:a-token-that-nobody-knows-at-all-0000", { fetch: servers.fetch }), /don't know this token\. Was the bot made there/);
});

test("nobody but the test account is heard, and what others write isn't kept", async (t) => {
  const { servers, next, log, telegram } = await world(t);
  const stranger = { id: 7_000_000_001, first_name: "Kim", is_bot: false };
  const push = (update) => servers.there.state.updates.push({ update_id: servers.there.state.nextUpdateId++, ...update });
  const chat = { id: stranger.id, type: "private" };
  const own = { id: ACCOUNT.id, type: "private" };
  push({ message: { message_id: 1, date: 1, from: stranger, chat, text: "a secret of a stranger" } });
  push({ message: { message_id: 2, date: 1, from: stranger, chat: { id: -100, type: "group" }, text: "a secret of a stranger" } });
  push({ message: { message_id: 3, date: 1, from: { id: ACCOUNT.id }, chat: { id: -100, type: "group" }, text: "a secret of a stranger" } });
  push({ callback_query: { id: "1", from: stranger, message: { message_id: 1, chat }, data: "allow" } });
  push({ message: { message_id: 4, date: 1, from: { id: ACCOUNT.id }, chat: own, photo: [], caption: "a picture" } });
  push({ callback_query: { id: "2", from: { id: ACCOUNT.id }, message: { message_id: 77, chat: own }, data: "allow" } });
  push({ message: { message_id: 5, date: 1, from: { id: ACCOUNT.id }, chat: own, text: "hej Kim", entities: [{ type: "text_mention", offset: 4, length: 3, user: stranger }, { type: "bold", offset: 0, length: 3 }] } });
  servers.there.person.say("det här är jag");
  const texts = (await soon(() => telegram.state.updates.length > 1 && telegram.state.updates, "both of the account's messages")).map(({ message }) => [message.text, message.entities]);
  assert.deepEqual(texts, [["hej Kim", [{ type: "bold", offset: 0, length: 3 }]], ["det här är jag", undefined]]);
  assert.deepEqual(log.filter(({ relay }) => relay === "left out").map(({ why }) => why), ["somebody else", "somebody else", "somebody else", "somebody else", "no text", "a button of a message that isn't on record"]);
  assert.doesNotMatch(JSON.stringify([log, telegram.state]), /secret|7000000001/);
  await next();
});

test("the test account says who it is with a code, once, and Hilla doesn't see that", async (t) => {
  const { servers, bot, next, chat, remembered, log, relay } = await world(t, { person: null });
  assert.deepEqual([(await relay.check()).mayWrite, (await relay.check()).why], [false, "The test account hasn't said who it is. Write only this in the chat with the bot: /start c0de"]);
  assert.equal((await bot("sendMessage", { chat_id: USER.id, text: "Hej!" })).body.description, "Bad Request: chat not found");
  assert.equal((await bot("setMyCommands", { commands: [], scope: { type: "chat", chat_id: USER.id } })).status, 400);
  assert.equal((await bot("setMyCommands", { commands: [{ command: "new", description: "Begin again" }] })).status, 200, "the bot's own menu, which it sets when it starts");
  assert.deepEqual(servers.asked.map(({ name }) => name).filter((name) => !["getMe", "getUpdates"].includes(name)), ["setMyCommands"]);
  const app = servers.there.person;
  for (const text of ["/start", "/start wrong", "hej"]) app.say(text);
  app.say("/start c0de");
  await soon(() => remembered.length > 0, "the account");
  assert.deepEqual(remembered.map(({ person }) => person), [ACCOUNT.id]);
  assert.deepEqual(chat(), []);
  assert.equal(log.filter(({ relay: what }) => what === "left out").length, 3);
  assert.deepEqual(await relay.check(), { mayWrite: true, mustShow: ["Test DC", "Hilla", "@hilla_try_bot"], address: "https://web.telegram.org/k/?test=1#@hilla_try_bot" });
  app.say("nu så");
  assert.equal((await next())[0].message.text, "nu så");
});

test("Telegram decides what is refused, and only what it took is on record", async (t) => {
  const { servers, bot, chat, telegram, log } = await world(t);
  const send = (body) => bot("sendMessage", { chat_id: USER.id, ...body });
  assert.match((await send({ text: "<b>half", parse_mode: "HTML" })).body.description, /can't parse entities/);
  servers.broken = (name) => name === "sendMessage" && { status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 7", parameters: { retry_after: 7 } } };
  assert.deepEqual((await send({ text: "Hej!" })).body.parameters, { retry_after: 7 });
  servers.broken = (name) => name === "sendMessage" && "gone";
  assert.equal((await send({ text: "Hej!" })).body.error_code, 502);
  assert.deepEqual(chat(), []);

  // Telegram took this one, but its answer didn't come. Only the log can say so, and OpenClaw doesn't send it again.
  servers.broken = (name) => name === "sendMessage" && "lost";
  assert.equal((await send({ text: "Hej!" })).body.error_code, 502);
  assert.deepEqual([servers.there.person.messages().length, chat().length], [1, 0]);
  assert.deepEqual(log.at(-1), { standIn: "telegram", method: "sendMessage", status: 502, messageId: undefined, error: "Bad Gateway: no answer from Telegram's test servers" });
  servers.broken = null;

  // What isn't in this chat doesn't get there, and files stay away from it altogether.
  const before = servers.asked.filter(({ name }) => name !== "getUpdates").length;
  assert.match((await bot("sendMessage", { chat_id: 42, text: "Hej!" })).body.description, /chat not found/);
  assert.match((await bot("editMessageText", { chat_id: USER.id, message_id: 1, text: "Hej!" })).body.description, /not found/);
  for (const method of ["sendPhoto", "sendDocument", "sendVoice", "forwardMessage"]) assert.equal((await bot(method, { chat_id: USER.id })).status, 404, method);
  for (const method of ["deleteWebhook", "logOut", "close", "getChat"]) assert.equal((await bot(method)).status, 200, method);
  telegram.failing.set("sendMessage", { status: 500, description: "made up", times: 1 });
  assert.equal((await send({ text: "Hej!" })).status, 500);
  assert.equal(servers.asked.filter(({ name }) => name !== "getUpdates").length, before);
});

test("no message is lost or comes twice when the evaluation stops and goes on", async (t) => {
  const servers = testServers();
  const first = await world(t, { servers });
  servers.there.person.say("ett");
  await first.next();
  first.relay.close();
  servers.there.person.say("två");
  const second = await world(t, { servers, folder: first.folder });
  assert.deepEqual((await second.next()).map(({ message }) => message.text), ["två"]);
  assert.deepEqual(second.chat().map(({ text }) => text), ["ett", "två"]);
});

test("a message may be written only while the token is that of the bot it was given for", async (t) => {
  const { servers, relay, log } = await world(t);
  assert.equal((await relay.check()).mayWrite, true);
  servers.broken = (name) => name === "getMe" && { status: 200, body: { ok: true, result: { ...THERE, id: 6_000_000_002 } } };
  assert.deepEqual([(await relay.check()).mayWrite, (await relay.check()).why], [false, "The token belongs to another bot now."]);
  servers.broken = () => ({ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } });
  assert.deepEqual([(await relay.check()).mayWrite, (await relay.check()).why], [false, "Telegram's test servers don't answer for this bot: Unauthorized"]);
  servers.there.person.say("hej");
  await soon(() => log.some(({ why }) => why === "Unauthorized"), "a note");
  servers.broken = null;
  servers.there.person.say("är du där?");
  await soon(() => log.some(({ relay: what }) => what === "works again"), "that it works again");
  assert.equal(log.filter(({ relay: what }) => what === "trouble").length, 1, "said once");
});

test("the person writes in the app, not here", async (t) => {
  const { telegram, servers } = await world(t);
  servers.there.person.say("hej");
  await soon(() => telegram.state.messages.length > 0, "the message");
  for (const act of [(person) => person.say("hej"), (person) => person.press(1, "Ja"), (person) => person.deliverAgain(500)]) assert.throws(() => act(telegram.person), /goes through Telegram's test servers\. Write there/);
});
