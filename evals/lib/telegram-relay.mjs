/**
 * Telegram's own test servers behind the stand-in for Telegram, for a few conversations through a real Telegram app: a test
 * account writes to a test bot there. They are apart from the Telegram everybody uses, with accounts, bots and chats of their
 * own. docs/operations/evaluation.md says how that goes ("Through the real Telegram").
 *
 * The twin knows nothing of it. It keeps its made-up bot and person, whose numbers are swapped here, both ways. Only this
 * process has the token, and `addressOf` is the only place that says where anything goes.
 */
import { randomBytes } from "node:crypto";
import { USER } from "./places.mjs";

const TOKEN = /^\d{3,20}:[\w-]{30,80}$/;
/** How long Telegram may hold a question for new messages, and how long any other one may take. */
const HOLD_SECONDS = 25;
const LONGEST_MS = 20_000;
const PAUSE_MS = 5_000;

function addressOf(token, method) {
  if (!TOKEN.test(token)) throw new Error("That isn't the token of a bot.");
  return `https://api.telegram.org/bot${token}/test/${method}`;
}

/**
 * @returns `{ status, body }` as Telegram has it. The address has the token, so no error says it. Without an answer nobody can
 *   know whether Telegram did it, and there is no way to ask. OpenClaw takes a 502 that way too, and doesn't send a message again.
 */
async function ask({ token, fetch, signal }, method, body = {}, { longestMs = LONGEST_MS } = {}) {
  const address = addressOf(token, method);
  const signals = [AbortSignal.timeout(longestMs), ...(signal ? [signal] : [])];
  try {
    const response = await fetch(address, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.any(signals), redirect: "error" });
    return { status: response.status, body: await response.json() };
  } catch {
    return { status: 502, body: { ok: false, error_code: 502, description: "Bad Gateway: no answer from Telegram's test servers" } };
  }
}

/** The bot that a token belongs to on the test servers, with what has to be kept of it. A code lets the test account say who it is. */
export async function meetBot(token, { fetch = globalThis.fetch } = {}) {
  const { status, body } = await ask({ token, fetch }, "getMe");
  if (!body.ok) throw new Error(status === 401 ? "Telegram's test servers don't know this token. Was the bot made there, with “Test DC” on the page?" : `Telegram's test servers don't answer: ${body.description}`);
  const { id, first_name: name, username } = body.result;
  return { token, bot: { id, name, username }, code: randomBytes(4).toString("hex"), person: null };
}

/**
 * @param known from `meetBot`. `person` is the test account's number, once it has written the code.
 * @param remember keeps `known` when that is so
 * @param state the chat's, which also says up to where Telegram's messages were read
 * @param log gets what was left out and why, without what it said
 */
export function createRelay({ known, remember, state, save, log = () => {}, fetch = globalThis.fetch, pauseMs = PAUSE_MS }) {
  const closing = new AbortController();
  const telegram = { token: known.token, fetch, signal: closing.signal };
  let trouble = null;

  /** Says once what is wrong, not at every try. */
  function noteTrouble(description) {
    if (description !== trouble) log({ relay: description ? "trouble" : "works again", ...(description ? { why: description } : {}) });
    trouble = description;
  }

  const isTheirs = ({ from, chat }) => known.person !== null && from?.id === known.person && chat?.id === known.person && chat.type === "private";

  function read(update, chat) {
    const { message, callback_query: press } = update;
    if (press) {
      if (!isTheirs({ from: press.from, chat: press.message?.chat })) return "somebody else";
      if (typeof press.data !== "string") return "a button without a value";
      return chat.takePress({ id: press.id, messageId: press.message.message_id, data: press.data }) ? null : "a button of a message that isn't on record";
    }
    if (known.person === null && message?.chat?.type === "private" && message.text === `/start ${known.code}`) {
      known.person = message.from.id;
      remember(known);
      log({ relay: "the test account has said who it is" });
      return null;
    }
    if (!message || !isTheirs(message)) return "somebody else";
    if (typeof message.text !== "string") return "no text";
    // One that names a user would give Hilla a number that isn't in this chat.
    const entities = message.entities?.filter(({ user }) => !user);
    chat.takeMessage({ id: message.message_id, at: new Date(message.date * 1000).toISOString(), text: message.text, replyTo: message.reply_to_message?.message_id, ...(entities?.length ? { entities } : {}) });
    return null;
  }

  async function readNext(chat) {
    const { body } = await ask(telegram, "getUpdates", { offset: state.readTo ?? 0, timeout: HOLD_SECONDS, allowed_updates: ["message", "callback_query"] }, { longestMs: (HOLD_SECONDS + 15) * 1000 });
    if (!body.ok) throw new Error(body.description);
    for (const update of body.result) {
      // Kept together with the message, so that none is lost or comes twice.
      state.readTo = update.update_id + 1;
      const leftOut = read(update, chat);
      if (leftOut) log({ relay: "left out", why: leftOut });
      save();
    }
  }

  /** The person's messages come from here until `close`. @param chat the stand-in they go to */
  async function listen(chat) {
    while (!closing.signal.aborted) {
      const problem = await readNext(chat).then(() => null, (error) => error.message);
      if (closing.signal.aborted) return;
      noteTrouble(problem);
      if (problem) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }

  return {
    listen,
    close: () => closing.abort(),
    /** What the twin's bot does there. Until the test account has said who it is, there is no chat with it, only the bot's own menu. */
    async passOn(method, body) {
      if (known.person === null && [body, ...Object.values(body)].some(namesTheChat)) return { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: chat not found" } };
      return ask(telegram, method, withNumbers(body, known.person));
    },
    /** Whether a message may be written now, and what has to be on the page before it is. */
    async check() {
      const { body } = await ask(telegram, "getMe");
      const { name, username } = known.bot;
      const page = { mustShow: ["Test DC", name, `@${username}`], address: `https://web.telegram.org/k/?test=1#@${username}` };
      if (!body.ok) return { mayWrite: false, why: `Telegram's test servers don't answer for this bot: ${body.description}`, ...page };
      if (body.result.id !== known.bot.id || body.result.username !== username) return { mayWrite: false, why: "The token belongs to another bot now.", ...page };
      if (known.person === null) return { mayWrite: false, why: `The test account hasn't said who it is. Write only this in the chat with the bot: /start ${known.code}`, ...page };
      return { mayWrite: true, ...page };
    },
  };
}

const namesTheChat = (value) => Boolean(value) && typeof value === "object" && String(value.chat_id) === String(USER.id);

/** What the twin asks for, in the chat with the test account. Its own number for the person means nothing to Telegram. */
function withNumbers(body, person) {
  const swap = (value) => (namesTheChat(value) ? { ...value, chat_id: person } : value);
  return Object.fromEntries(Object.entries(swap(body)).map(([name, value]) => [name, swap(value)]));
}
