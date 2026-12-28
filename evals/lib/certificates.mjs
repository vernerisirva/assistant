/**
 * Certificates for the stand-ins, so that the twin's helpers can go on using https and the real host names. The authority
 * is made for this evaluation, and only the twin's own processes trust it (NODE_EXTRA_CA_CERTS). This Mac doesn't.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAYS = "90";

/** Makes what isn't there yet. @returns `{ key, cert }` for a server that answers for `hosts` */
export function certificates({ keys, certs, hosts, openssl = "/usr/bin/openssl" }) {
  const wanted = JSON.stringify([...hosts].sort());
  const [names, key, cert] = ["hosts.json", "server.key", "server.pem"].map((name) => join(keys, name));
  if (!existsSync(names) || readFileSync(names, "utf8") !== wanted) {
    mkdirSync(keys, { recursive: true, mode: 0o700 });
    mkdirSync(certs, { recursive: true });
    const run = (...args) => execFileSync(openssl, args, { cwd: keys, stdio: "pipe" });
    const file = (name, text) => writeFileSync(join(keys, name), text, { mode: 0o600 });
    file("authority.cnf", "[req]\ndistinguished_name=name\nx509_extensions=authority\nprompt=no\n[name]\nCN=Hilla evaluation, only for its twin\n[authority]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n");
    file("server.cnf", "[req]\ndistinguished_name=name\nprompt=no\n[name]\nCN=stand-ins\n");
    file("server.ext", `basicConstraints=CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}\n`);
    run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", DAYS, "-config", "authority.cnf", "-keyout", "authority.key", "-out", "authority.pem");
    run("req", "-newkey", "rsa:2048", "-nodes", "-sha256", "-config", "server.cnf", "-keyout", "server.key", "-out", "server.csr");
    run("x509", "-req", "-in", "server.csr", "-CA", "authority.pem", "-CAkey", "authority.key", "-CAcreateserial", "-sha256", "-days", DAYS, "-extfile", "server.ext", "-out", "server.pem");
    writeFileSync(join(certs, "authority.pem"), readFileSync(join(keys, "authority.pem")));
    file("hosts.json", wanted);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
