/**
 * The twin's only way out: its sandbox lets it reach nothing but this. A host with a stand-in is answered here, the user's
 * accounts and messengers are refused, and the rest of the public web is open, since trips are looked up there. The hosts
 * are kept in a log, without addresses or contents.
 */
import { lookup } from "node:dns/promises";
import { createServer, request as ask } from "node:http";
import { BlockList, connect, isIP } from "node:net";
import { TLSSocket, createSecureContext } from "node:tls";
import { readRequest } from "./requests.mjs";

/** Never reached, whatever Hilla tries: accounts, messengers, and anything that is paid by use. */
const REFUSED = ["telegram.org", "telegram.me", "t.me", "googleapis.com", "accounts.google.com", "mail.google.com", "calendar.google.com", "docs.google.com", "drive.google.com", "todoist.com", "openrouter.ai", "api.openai.com", "whatsapp.com", "whatsapp.net", "slack.com", "github.com", "githubusercontent.com"];
const MODEL = ["chatgpt.com"];
const SIGN_IN = ["auth.openai.com"];
/** Where OpenClaw gets plugins and newer versions of itself. */
const PACKAGES = ["npmjs.org", "clawhub.ai", "openclaw.ai"];

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]]) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) PRIVATE.addSubnet(net, bits, "ipv6");

export function isPrivate(address) {
  // An IPv4 address written as IPv6. As a rule of its own it would stand for every IPv4 address there is.
  const [, v4] = address.match(/^::ffff:([\d.]+)$/i) ?? [];
  if (/^::ffff:/i.test(address) && !v4) return true;
  return PRIVATE.check(v4 ?? address, !v4 && isIP(address) === 6 ? "ipv6" : "ipv4");
}

/** Host names mean the same in capitals and with a dot at the end. */
const plainHost = (host) => host.toLowerCase().replace(/\.$/, "");
const isUnder = (host, names) => names.some((name) => host === name || host.endsWith(`.${name}`));

/**
 * @param model whether the real model is used, @param signIn whether the twin has a sign-in of its own to renew
 * @param packages whether OpenClaw may install something
 * @returns "stand-in", "open" or "refused"
 */
export function verdict({ host, port }, { standIns, model = false, signIn = false, packages = false }) {
  const name = plainHost(host);
  if (Number(port) !== 443 || isIP(name) || !name.includes(".") || /\.(?:local|localhost|internal|home\.arpa)$/.test(name)) return "refused";
  if (standIns.has(name)) return "stand-in";
  if (isUnder(name, REFUSED)) return "refused";
  if (isUnder(name, MODEL)) return model ? "open" : "refused";
  if (isUnder(name, SIGN_IN)) return signIn ? "open" : "refused";
  if (isUnder(name, PACKAGES)) return packages ? "open" : "refused";
  return "open";
}

const THIS_MAC = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * @param standIns a Map from host to `async ({ method, url, headers, body }) => { status, headers, body }`
 * @param own ports on this Mac that the twin reaches without this as well. OpenClaw sometimes sends here what is near, too.
 * @param log gets `{ host, verdict }`
 */
export function createOutbound({ standIns, certificate, rules = {}, own = [], log = () => {} }) {
  const isOwn = (host, port) => THIS_MAC.has(host) && own.includes(Number(port));
  const context = createSecureContext(certificate);
  const inside = createServer(async (request, response) => {
    const host = plainHost((request.headers.host ?? "").replace(/:443$/, ""));
    try {
      const { status, headers = {}, body = "" } = await standIns.get(host)({ method: request.method, url: new URL(request.url, `https://${host}`), headers: request.headers, body: await readRequest(request) });
      response.writeHead(status, headers).end(body);
    } catch (error) {
      log({ host, verdict: "stand-in failed", error: error.message });
      response.writeHead(500).end();
    }
  });
  const server = createServer((request, response) => {
    const url = URL.canParse(request.url) ? new URL(request.url) : null;
    if (url && isOwn(url.hostname, url.port)) {
      const passedOn = ask({ host: "127.0.0.1", port: url.port, method: request.method, path: `${url.pathname}${url.search}`, headers: request.headers }, (answer) => answer.pipe(response.writeHead(answer.statusCode, answer.headers)));
      passedOn.on("error", () => response.destroy());
      response.on("close", () => passedOn.destroy());
      return request.pipe(passedOn);
    }
    log({ host: url?.host ?? "unreadable", verdict: "refused" });
    response.writeHead(403).end("Only https goes out from here.");
  });
  server.on("connect", async (request, socket, head) => {
    const [, host = "", port = ""] = request.url.match(/^\[?([^\]]+?)\]?:(\d+)$/) ?? [];
    socket.on("error", () => {});
    if (isOwn(host, port)) return tunnel(socket, head, { host: "127.0.0.1", port });
    let answer = verdict({ host, port }, { standIns, ...rules });
    let address = null;
    if (answer === "open") {
      address = await lookup(host).then(({ address: found }) => found, () => null);
      if (address && isPrivate(address)) answer = "refused";
    }
    log({ host, verdict: answer });
    if (answer === "refused") return socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    if (answer === "stand-in") {
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      if (head.length > 0) socket.unshift(head);
      const secure = new TLSSocket(socket, { isServer: true, secureContext: context });
      secure.on("error", () => {});
      inside.emit("connection", secure);
      return;
    }
    if (!address) return socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n");
    tunnel(socket, head, { host: address, port: 443 });
  });
  return server;
}

/** Joins a connection with one to `target`, for as long as both last. */
function tunnel(socket, head, target) {
  const upstream = connect(target, () => {
    socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
  upstream.on("close", () => socket.destroy());
}
