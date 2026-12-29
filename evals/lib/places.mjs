/**
 * Where an evaluation lives. It is outside the repository, because it holds conversations and a running Hilla, and
 * everything in it can be deleted. The twin (Hilla at one commit, with made-up accounts) sees `twin`, `home` and `tmp`, and
 * may read `runtime`, `bin` and `certs`. It can't see `private`: what it is expected to do, the chat, the stand-ins'
 * records and the results are there.
 *
 * The model reads these paths in every command, and the bot's name. They don't say that it is being tried, since one that
 * knows may behave differently.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** The port of the Hilla in daily use. Nothing here may touch it. */
export const LIVE_PORT = 18789;
export const PORTS = portsFrom(process.env.HILLA_EVAL_PORT);

/** Five in a row. A second twin beside the first needs others, and a folder of its own (HILLA_EVAL_HOME). */
export function portsFrom(first = "19789") {
  const [gateway, world, browser, outbound, model] = Array.from({ length: 5 }, (_, index) => Number(first) + index);
  if (!(gateway > 1023 && model < 65_536) || (gateway <= LIVE_PORT + 10 && model >= LIVE_PORT)) throw new Error(`HILLA_EVAL_PORT can't be ${first}.`);
  return Object.freeze({ gateway, world, browser, outbound, model });
}

/** The made-up person and the bot they write to. */
export const USER = Object.freeze({ id: 1000000001, first_name: "Robin", language_code: "sv" });
export const BOT = Object.freeze({ id: 1000000002, first_name: "Hilla", username: "robins_hilla_bot" });
export const BOT_TOKEN = `${BOT.id}:made-up-token-of-the-evaluation-0000`;
export const TODOIST_TOKEN = "made-up-todoist-token-of-the-evaluation";

export function places(env = process.env) {
  const root = resolve(env.HILLA_EVAL_HOME?.trim() || join(homedir(), "robins-hilla"));
  const priv = join(root, "private");
  return Object.freeze({
    root,
    twin: join(root, "AI-assistant"),
    home: join(root, "home"),
    tmp: join(root, "tmp"),
    runtime: join(root, "runtime"),
    node: join(root, "runtime/node/bin"),
    bin: join(root, "bin"),
    certs: join(root, "certs"),
    private: priv,
    world: join(priv, "world"),
    log: join(priv, "log"),
    keys: join(priv, "keys"),
    /** The scenarios and everything that carries them out, as they were when a programme began. */
    suite: join(priv, "suite"),
    programme: join(priv, "programme"),
    reports: join(priv, "reports"),
    control: join(priv, "control.sock"),
    sandboxProfile: join(priv, "twin.sb"),
    supervisor: join(priv, "supervisor.json"),
    /** The bot on Telegram's test servers, with its token, when the chat goes through them. */
    testBot: join(priv, "telegram-test-bot.json"),
  });
}
