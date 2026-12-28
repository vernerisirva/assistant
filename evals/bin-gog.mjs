#!/usr/bin/env node
// `gog` for the twin: lib/calendar.mjs answers. Copied to the evaluation's bin folder, with the port filled in.
const response = await fetch("http://127.0.0.1:WORLD_PORT/gog", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(process.argv.slice(2)) });
const { code, stdout, stderr } = await response.json();
process.stdout.write(stdout);
process.stderr.write(stderr);
process.exitCode = code;
