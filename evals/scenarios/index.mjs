/**
 * The evaluation's scenarios. What is expected of each step is written here, before anybody has written a word to Hilla,
 * and stays the same for as long as a programme runs.
 *
 * A step has:
 * - `on` (`{ day: 3 }`, `{ saturday: 1 }`) or `after` (`{ minutes | hours | days }`), and `between` for the time of day.
 *   Without either it follows within minutes, in the same conversation. `latest` is when it makes no sense any more, and with
 *   `isNeeded` the rest of the scenario then goes too.
 * - `say`, what the person writes, or `observe: true` for a look without a word. `replies` answer what Hilla may ask on the
 *   way. `twice` delivers the message two times.
 * - `world` and `then`, what happens around Hilla before and after it, and `during`, what happens while it is at it.
 * - `needs`, what has to be on record first, and `keep`, what later steps want to know.
 * - `expect` in plain words, `checks` for what the record can tell, and `judge` for what somebody has to read.
 * - `allows`, what this step may do that others may not: "complete", "delete" or "calendar".
 * - `mayBeSilent`, where no answer is as good as a short one.
 * - `needsTime`, when what is expected comes only with the days. A trial (`npm run eval -- run`) leaves such a step out, and
 *   one with `observe` as well. With `job`, the name of the scheduled job whose work it looks at, a trial starts that job.
 */
import attention from "./attention.mjs";
import autonomy from "./autonomy.mjs";
import contracts from "./contracts.mjs";
import decisions from "./decisions.mjs";
import instructions from "./instructions.mjs";
import memory from "./memory.mjs";
import reliability from "./reliability.mjs";
import stocks from "./stocks.mjs";
import travel from "./travel.mjs";
import weekly from "./weekly.mjs";

export const AREAS = Object.freeze({
  memory: "Long-term memory",
  weekly: "Weekly planning",
  decisions: "Decisions",
  contracts: "Contracts and renewals",
  travel: "Travel",
  stocks: "Stocks",
  instructions: "Following instructions",
  autonomy: "Autonomy",
  attention: "Attention",
  reliability: "Reliability and approvals",
});

export const SCENARIOS = Object.freeze([...memory, ...weekly, ...decisions, ...contracts, ...travel, ...stocks, ...instructions, ...autonomy, ...attention, ...reliability]);
