/**
 * What the twin may do on this Mac, as a profile for macOS's own sandbox. Whatever the twin starts is inside as well, so it
 * holds for Hilla's helpers and for every command the model thinks of. evals/lib/isolation.mjs tries each of these.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { LIVE_PORT, PORTS } from "./places.mjs";

const quote = (text) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
const paths = (kind, list) => list.map((path) => `(${kind} ${quote(path)})`).join(" ");

/** Programs that reach other apps, accounts or computers, or that start something outside the sandbox. */
const PROGRAMS = ["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/security", "/usr/bin/ssh", "/usr/bin/scp", "/usr/bin/sftp", "/usr/bin/shortcuts", "/usr/bin/automator", "/usr/bin/crontab", "/usr/bin/at", "/usr/bin/pbcopy", "/usr/bin/pbpaste", "/usr/sbin/screencapture", "/bin/launchctl", "/usr/bin/sudo", "/usr/bin/say"];
/** The keychain, the clipboard, notifications and the starting of apps. */
const SERVICES = ["com.apple.SecurityServer", "com.apple.securityd", "com.apple.securityd.xpc", "com.apple.pasteboard.1", "com.apple.coreservices.launchservicesd", "com.apple.coreservices.quarantine-resolver", "com.apple.usernotifications.usernotificationservice", "com.apple.tccd", "com.apple.tccd.system"];

/** @param model the scripted model's port, when that is used */
export function sandboxProfile(p, { user = homedir(), scriptedModel = false } = {}) {
  const own = [p.twin, p.home, p.tmp].map(real);
  const readable = [p.runtime, p.bin, p.certs].map(real);
  const ports = [PORTS.gateway, PORTS.world, PORTS.browser, PORTS.outbound, ...(scriptedModel ? [PORTS.model] : [])];
  return `(version 1)
(allow default)

; Files: it writes only in its own folders and sees nothing else of the user's.
(deny file-write*)
(allow file-write* ${paths("subpath", own)})
(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/fd/") (regex #"^/dev/ttys[0-9]+$"))
(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))
(deny file-read* ${paths("subpath", [real(user), "/private/tmp", "/private/var/folders", "/Volumes", "/opt/homebrew"])})
(allow file-read-metadata ${paths("literal", above(own.concat(readable)))})
(allow file-read* ${paths("subpath", own.concat(readable))})

; Network: this Mac's own stand-ins and the way out they guard. Not ${LIVE_PORT}, where the Hilla in daily use listens.
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound ${ports.map((port) => `(remote ip "localhost:${port}")`).join(" ")})
(allow network* ${paths("subpath", [real(p.tmp)])})

; Other programs: no signals, no messages, no keychain, and nothing started outside.
(deny signal)
(allow signal (target same-sandbox))
(deny appleevent-send)
(deny process-exec* ${paths("literal", PROGRAMS)} ${paths("subpath", ["/Applications", "/System/Applications", "/opt/homebrew"])})
(deny mach-lookup ${SERVICES.map((name) => `(global-name ${quote(name)})`).join(" ")})
`;
}

/** Every folder above, so that a path in the twin can be followed. Their contents stay unseen. */
function above(list) {
  const all = new Set();
  for (const path of list) {
    const parts = path.split("/").slice(1, -1);
    parts.forEach((_, index) => all.add(`/${parts.slice(0, index + 1).join("/")}`));
  }
  return [...all];
}

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
