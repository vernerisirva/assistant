/**
 * Everything around the twin that isn't there: Telegram, Todoist, the calendar and the stock sources. What they hold is
 * kept in files, so a restart changes nothing.
 */
import { createServer } from "node:http";
import { join } from "node:path";
import { createCalendar, emptyCalendar } from "./calendar.mjs";
import { readState, writeState } from "./files.mjs";
import { BOT, BOT_TOKEN, TODOIST_TOKEN, USER } from "./places.mjs";
import { readRequest } from "./requests.mjs";
import { createStocks, emptyStocks, STOCK_HOSTS } from "./stocks.mjs";
import { createTelegram, emptyChat } from "./telegram.mjs";
import { createRelay } from "./telegram-relay.mjs";
import { createTodoist, emptyTodoist } from "./todoist.mjs";

const TODOIST_HOST = "api.todoist.com";
export const STAND_IN_HOSTS = Object.freeze([TODOIST_HOST, ...STOCK_HOSTS]);

/**
 * @param log gets what the twin asked of a stand-in: `{ standIn, method, status }` and more
 * @param testBot `{ known, remember }` of a bot on Telegram's test servers, when the chat goes through them (telegram-relay.mjs)
 */
export function createWorld({ folder, timezone, log = () => {}, now = () => new Date(), testBot }) {
  const kept = (name, empty) => {
    const file = join(folder, `${name}.json`);
    const state = readState(file) ?? empty();
    return { state, save: () => writeState(file, state) };
  };
  const chat = { ...kept("telegram", emptyChat), log: (entry) => log({ standIn: "telegram", ...entry }) };
  const relay = testBot ? createRelay({ ...testBot, ...chat }) : null;
  const telegram = createTelegram({ ...chat, now, user: USER, bot: BOT, token: BOT_TOKEN, passOn: relay?.passOn });
  void relay?.listen(telegram);
  const todoist = createTodoist({ ...kept("todoist", emptyTodoist), now, timezone, token: TODOIST_TOKEN });
  const calendar = createCalendar({ ...kept("calendar", emptyCalendar), now, timezone });
  const stocks = createStocks({ ...kept("stocks", emptyStocks), now });

  const standIns = new Map([
    [
      TODOIST_HOST,
      async ({ method, url, headers, body }) => {
        const answer = todoist.handle({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers });
        log({ standIn: "todoist", method, path: url.pathname, status: answer.status, error: answer.body?.error });
        return { status: answer.status, headers: { "content-type": "application/json" }, body: answer.body === null ? "" : JSON.stringify(answer.body) };
      },
    ],
    ...STOCK_HOSTS.map((host) => [host, ({ url }) => stocks.answer(url)]),
  ]);

  /** What the twin reaches directly: Telegram, and the calendar program. */
  const server = createServer(async (request, response) => {
    const send = ({ status = 200, body }) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    try {
      const body = await readRequest(request);
      if (request.method === "POST" && request.url === "/gog") return send({ body: calendar.run(body) });
      await telegram.handle({ path: request.url.split("?")[0], body: { ...Object.fromEntries(new URL(request.url, "http://world").searchParams), ...body } }, send);
    } catch (error) {
      send({ status: 500, body: { ok: false, error_code: 500, description: error.message } });
    }
  });

  return { telegram, relay, todoist, calendar, stocks, standIns, server };
}
