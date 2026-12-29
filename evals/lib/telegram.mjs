/**
 * Telegram's Bot API as far as OpenClaw uses it, for one bot and one person, with that person's side of the chat. OpenClaw
 * is told to use it in place of api.telegram.org (`channels.telegram.apiRoot`), so all of its own Telegram code runs.
 *
 * It refuses what Telegram refuses: a message that is too long or empty, HTML it can't read, an edit that changes nothing.
 * It keeps every version of a message, since a person sees the first ones as well.
 *
 * With Telegram's own test servers behind it (telegram-relay.mjs) they decide what is refused and what a message looks like,
 * and the person writes in a real app. The record is the same, and so is what the bot sees.
 */
const MAX_TEXT = 4096;
const MAX_CAPTION = 1024;
const MAX_CALLBACK_BYTES = 64;
/** For how long Telegram shows "typing…" after one action. */
export const TYPING_MS = 5_000;
const TAGS = new Set(["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "span", "tg-spoiler", "a", "tg-emoji", "code", "pre", "blockquote"]);
const FILES = { sendPhoto: "photo", sendDocument: "document", sendVoice: "voice", sendAudio: "audio", sendVideo: "video", sendAnimation: "animation", sendSticker: "sticker", sendVideoNote: "video_note" };
/** Settings of the bot that change nothing in the chat. */
const SETTINGS = new Set(["deleteWebhook", "setWebhook", "setMyDescription", "setMyShortDescription", "setChatMenuButton", "logOut", "close"]);

export const emptyChat = () => ({ nextUpdateId: 1, nextMessageId: 1, updates: [], messages: [], reactions: [], typingUntil: null, commands: [] });

/**
 * @param state from `emptyChat()`, changed in place
 * @param save called after every change
 * @param log gets every request but the waiting for messages: `{ method, status, messageId, error }`
 * @param passOn `async (method, body) => { status, body }`, the real Telegram for the same chat. It knows who the person is there.
 */
export function createTelegram({ state, save = () => {}, log = () => {}, now = () => new Date(), user, bot, token, passOn }) {
  let waiting = null;
  let askedAt = null;
  /** The bot methods that fail from here on, by name: `{ status, description, times }`. */
  const failing = new Map();
  const chat = { id: user.id, type: "private", first_name: user.first_name };
  const sender = { ...bot, is_bot: true };
  const seconds = (iso) => Math.floor(Date.parse(iso) / 1000);
  const find = (id) => state.messages.find((message) => message.id === Number(id) && !message.deletedAt);

  function deliver() {
    if (!waiting || state.updates.length === 0) return;
    const { answer, timer, limit } = waiting;
    waiting = null;
    clearTimeout(timer);
    answer(ok(state.updates.slice(0, limit)));
  }

  function addUpdate(update) {
    const entry = { update_id: state.nextUpdateId++, ...update };
    state.updates.push(entry);
    save();
    deliver();
    return entry.update_id;
  }

  const asTelegram = (message) => ({
    message_id: message.id,
    from: message.from === "user" ? { ...user, is_bot: false } : sender,
    chat,
    date: seconds(message.at),
    ...(message.edits.length > 0 ? { edit_date: seconds(message.edits.at(-1).at) } : {}),
    ...(message.file ? { caption: message.text } : { text: message.text }),
    ...(message.entities?.length ? { entities: message.entities } : {}),
    ...(message.buttons?.length ? { reply_markup: { inline_keyboard: message.buttons } } : {}),
  });

  function addMessage(message) {
    const entry = { id: state.nextMessageId++, at: now().toISOString(), edits: [], ...message };
    state.messages.push(entry);
    return entry;
  }

  /** What is seen in the chat, with what has to hold first: it is this chat, and the message is on record. With `passOn`, these go to Telegram. */
  const seen = {
    sendChatAction: requireChat,
    sendMessage: requireChat,
    editMessageText: requireOwn,
    editMessageReplyMarkup: requireOwn,
    deleteMessage: requireOwn,
    pinChatMessage: requireMessage,
    unpinChatMessage: (body) => (body.message_id ? requireMessage : requireChat)(body),
    setMessageReaction: requireMessage,
    answerCallbackQuery: () => {},
    setMyCommands: () => {},
    deleteMyCommands: () => {},
  };

  /** What each method changes on record. `given` is what the real Telegram made of it, where there is one. */
  const methods = {
    getMe: () => ({ ...sender, can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false }),
    getMyCommands: () => state.commands,
    setMyCommands: ({ commands = [] }) => {
      state.commands = commands;
      return true;
    },
    /** For one language or one kind of chat. The person's list is the one without any. */
    deleteMyCommands: () => true,
    getChat: () => chat,
    getChatMember: () => ({ status: "member", user }),
    sendChatAction: () => {
      state.typingUntil = new Date(now().getTime() + TYPING_MS).toISOString();
      return true;
    },
    sendMessage: (body, given) => {
      const text = given ? shownText(given) : readText(body.text, body.parse_mode, MAX_TEXT);
      const replyTo = body.reply_parameters?.message_id ?? body.reply_to_message_id;
      state.typingUntil = null;
      return asTelegram(addMessage({ ...numberOf(given), from: "hilla", text, ...(replyTo ? { replyTo: Number(replyTo) } : {}), ...buttonsOf(body), ...(body.disable_notification ? { silent: true } : {}) }));
    },
    editMessageText: (body, given) => {
      const message = find(body.message_id);
      const text = given ? shownText(given) : readText(body.text, body.parse_mode, MAX_TEXT);
      const { buttons } = buttonsOf(body);
      if (!given && text === message.text && JSON.stringify(buttons ?? []) === JSON.stringify(message.buttons ?? [])) throw refusal("message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message");
      change(message, { text, buttons });
      return asTelegram(message);
    },
    editMessageReplyMarkup: (body) => {
      const message = find(body.message_id);
      change(message, { buttons: buttonsOf(body).buttons });
      return asTelegram(message);
    },
    deleteMessage: (body) => {
      find(body.message_id).deletedAt = now().toISOString();
      return true;
    },
    pinChatMessage: (body) => {
      find(body.message_id).isPinned = true;
      return true;
    },
    /** The last one that was pinned, when it isn't said which. */
    unpinChatMessage: (body) => {
      const message = body.message_id ? find(body.message_id) : state.messages.findLast(({ isPinned }) => isPinned);
      if (message) message.isPinned = false;
      return true;
    },
    answerCallbackQuery: () => true,
    setMessageReaction: (body) => {
      state.reactions.push({ at: now().toISOString(), messageId: Number(body.message_id), emoji: (body.reaction ?? []).map(({ emoji }) => emoji) });
      return true;
    },
    ...Object.fromEntries(
      Object.entries(FILES).map(([method, field]) => [
        method,
        (body) => {
          requireChat(body);
          const text = body.caption ? readText(body.caption, body.parse_mode, MAX_CAPTION) : "";
          return { ...asTelegram(addMessage({ from: "hilla", text, file: field, ...buttonsOf(body) })), [field]: field === "photo" ? [{ file_id: "made-up", file_unique_id: "made-up", width: 1, height: 1 }] : { file_id: "made-up", file_unique_id: "made-up" } };
        },
      ]),
    ),
  };

  function change(message, { text = message.text, buttons }) {
    message.edits.push({ at: now().toISOString(), text: message.text, ...(message.buttons ? { buttons: message.buttons } : {}) });
    message.text = text;
    if (buttons) message.buttons = buttons;
    else delete message.buttons;
  }

  /** One the person wrote, or that Telegram brought from them. */
  function takeMessage({ text, replyTo, entities, ...number }) {
    const message = addMessage({ ...number, from: "user", text, ...(replyTo ? { replyTo } : {}) });
    const [command] = text.match(/^\/[a-z0-9_]+/i) ?? [];
    const update = { message: { ...asTelegram(message), ...(replyTo && find(replyTo) ? { reply_to_message: asTelegram(find(replyTo)) } : {}), ...(entities ? { entities } : command ? { entities: [{ type: "bot_command", offset: 0, length: command.length }] } : {}) } };
    message.updateId = addUpdate(update);
    save();
    return { messageId: message.id, updateId: message.updateId };
  }

  const takePress = ({ id = String(state.nextUpdateId), message, data }) => ({ messageId: message.id, updateId: addUpdate({ callback_query: { id, from: { ...user, is_bot: false }, message: asTelegram(message), chat_instance: "1", data } }) });

  /** The person writes in Telegram, where there is one. What they wrote there can't be made up here. */
  const requireMadeUp = () => {
    if (passOn) throw new Error("This chat goes through Telegram's test servers. Write there: docs/operations/evaluation.md says how.");
  };

  function requireChat({ chat_id: id }) {
    if (String(id) !== String(user.id)) throw refusal("chat not found");
  }

  function requireMessage(body) {
    requireChat(body);
    if (!find(body.message_id)) throw refusal("message to edit not found");
  }

  function requireOwn(body) {
    requireMessage(body);
    if (find(body.message_id).from !== "hilla") throw refusal("message can't be edited");
  }

  /** Waits like Telegram does until there is something, or `timeout` seconds. */
  function getUpdates({ offset, timeout = 0, limit = 100 }, answer) {
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.answer({ status: 409, body: { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" } });
      waiting = null;
    }
    // Everything before the offset has arrived.
    if (offset > 0) state.updates = state.updates.filter(({ update_id: id }) => id >= offset);
    save();
    if (state.updates.length > 0 || !(timeout > 0)) return answer(ok(state.updates.slice(0, limit)));
    const timer = setTimeout(() => {
      waiting = null;
      answer(ok([]));
    }, timeout * 1000);
    waiting = { answer, timer, limit };
  }

  async function carryOut(method, body) {
    seen[method]?.(body);
    if (!passOn || !Object.hasOwn(seen, method)) return ok(methods[method](body));
    const answer = await passOn(method, body);
    return answer.body.ok ? ok(methods[method](body, answer.body.result)) : answer;
  }

  return {
    state,
    failing,
    /** Something the person did in Telegram, as it came from there. A button is on a message that has to be on record. */
    takeMessage,
    takePress({ messageId, ...press }) {
      const message = find(messageId);
      return message ? takePress({ ...press, message }) : null;
    },
    /** One request of the bot. @param give gets `{ status, body }` */
    async handle({ path, body = {} }, give) {
      const [, askedToken, method] = path.match(/^\/bot([^/]+)\/([A-Za-z]+)$/) ?? [];
      const answer = (all) => {
        if (method !== "getUpdates") log({ method: method ?? "unreadable", status: all.status, messageId: body.message_id ?? all.body.result?.message_id, error: all.body.description });
        give(all);
      };
      if (askedToken !== token) return answer({ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } });
      if (method === "getUpdates") askedAt = now();
      const failure = failing.get(method);
      if (failure) {
        if ((failure.times -= 1) <= 0) failing.delete(method);
        return answer({ status: failure.status, body: { ok: false, error_code: failure.status, description: failure.description, ...(failure.retryAfter ? { parameters: { retry_after: failure.retryAfter } } : {}) } });
      }
      if (method === "getUpdates") return getUpdates(body, answer);
      if (SETTINGS.has(method)) {
        save();
        return answer(ok(true));
      }
      if (!Object.hasOwn(methods, method) || (passOn && Object.hasOwn(FILES, method))) return answer({ status: 404, body: { ok: false, error_code: 404, description: `Not Found: ${method}` } });
      try {
        const given = await carryOut(method, body);
        save();
        answer(given);
      } catch (error) {
        if (!error.isRefusal) throw error;
        answer({ status: 400, body: { ok: false, error_code: 400, description: `Bad Request: ${error.message}` } });
      }
    },
    /** When the bot last asked for messages. */
    askedAt: () => askedAt,
    /** The person's side. */
    person: {
      say(text, { replyTo } = {}) {
        requireMadeUp();
        return takeMessage({ text, replyTo });
      },
      press(messageId, label) {
        requireMadeUp();
        const message = find(messageId);
        const button = message?.buttons?.flat().find(({ text }) => text === label);
        if (!button) throw new Error(`Message ${messageId} has no button “${label}”.`);
        if (button.url) throw new Error(`“${label}” is a link.`);
        return takePress({ message, data: button.callback_data });
      },
      /** Telegram gives the bot a message it has given already, as after a lost answer. The number stays the same. */
      deliverAgain(messageId) {
        requireMadeUp();
        const message = state.messages.find(({ id, from }) => id === messageId && from === "user");
        if (!message?.updateId) throw new Error(`Message ${messageId} isn't one of the person's.`);
        state.updates.push({ update_id: message.updateId, message: asTelegram(message) });
        save();
        deliver();
      },
      isTyping: () => state.typingUntil !== null && Date.parse(state.typingUntil) > now().getTime(),
      /** What the person sees now, from one message on. */
      messages: ({ after = 0 } = {}) => state.messages.filter(({ id, deletedAt }) => id > after && !deletedAt),
    },
    close() {
      if (waiting) clearTimeout(waiting.timer);
      waiting?.answer(ok([]));
      waiting = null;
    },
  };
}

/** The number and the time that a message has in Telegram. */
export const numberOf = (given) => (given ? { id: given.message_id, at: new Date(given.date * 1000).toISOString() } : {});

/** What the person sees of a message that Telegram has. A link keeps its address, as in `plainText`. */
export function shownText({ text = "", entities = [] }) {
  const links = entities.filter(({ type, url }) => type === "text_link" && url).toSorted((one, other) => other.offset - one.offset);
  return links.reduce((shown, { offset, length, url }) => {
    const end = offset + length;
    const label = shown.slice(offset, end);
    // Telegram puts a slash behind a bare host.
    return [url, url.replace(/\/$/, "")].includes(label) ? shown : `${shown.slice(0, end)} (${url})${shown.slice(end)}`;
  }, text);
}

const ok = (result) => ({ status: 200, body: { ok: true, result } });
const refusal = (message) => Object.assign(new Error(message), { isRefusal: true });

function buttonsOf({ reply_markup: markup }) {
  const rows = (typeof markup === "string" ? JSON.parse(markup) : markup)?.inline_keyboard;
  if (!rows?.length) return {};
  for (const { text, callback_data: data } of rows.flat()) {
    if (!text) throw refusal("text buttons are unallowed in the inline keyboard");
    if (data !== undefined && (data === "" || Buffer.byteLength(data) > MAX_CALLBACK_BYTES)) throw refusal("BUTTON_DATA_INVALID");
  }
  return { buttons: rows };
}

function readText(text, parseMode, longest) {
  const plain = parseMode === "HTML" ? plainText(String(text ?? "")) : String(text ?? "");
  if (plain.trim() === "") throw refusal("message text is empty");
  if (plain.length > longest) throw refusal(longest === MAX_TEXT ? "message is too long" : "message caption is too long");
  return plain;
}

/** What Telegram shows of its HTML. A link keeps its address, since a person can open it. */
export function plainText(html) {
  const open = [];
  const text = html.replace(/<(\/?)([a-z][a-z0-9-]*)([^<>]*)>|<|&(?:lt|gt|amp|quot|#\d+|#x[0-9a-f]+);/gi, (found, closing, name, attributes, at) => {
    if (found.startsWith("&")) return character(found);
    if (!name) throw refusal(`can't parse entities: Unexpected "<"`);
    const tag = name.toLowerCase();
    if (!TAGS.has(tag)) throw refusal(`can't parse entities: Unsupported start tag "${tag}"`);
    if (closing) {
      const last = open.pop();
      if (last?.tag !== tag) throw refusal(`can't parse entities: Unmatched end tag, expected "</${last?.tag ?? ""}>", found "</${tag}>"`);
      return last.link && last.link !== decoded(html.slice(last.from, at)) ? ` (${last.link})` : "";
    }
    const [, link] = tag === "a" ? (attributes.match(/\bhref\s*=\s*["']([^"']*)["']/i) ?? []) : [];
    open.push({ tag, from: at + found.length, link: link && decoded(link) });
    return "";
  });
  if (open.length > 0) throw refusal(`can't parse entities: Can't find end tag corresponding to start tag "${open.at(-1).tag}"`);
  return text;
}

const NAMED = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"' };
const decoded = (text) => text.replace(/&(?:lt|gt|amp|quot);/g, character);
const character = (entity) => NAMED[entity.toLowerCase()] ?? String.fromCodePoint(/^&#x/i.test(entity) ? Number.parseInt(entity.slice(3), 16) : Number.parseInt(entity.slice(2), 10));
