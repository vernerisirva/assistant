import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnvText } from "../scripts/lib/env.mjs";
import { namedCredentials } from "../scripts/lib/redact.mjs";
import { isInUse, loadAgentAccess, serviceArgs } from "../scripts/lib/agent-access.mjs";
import { buildOpenClawConfig, writeOpenClawConfig } from "../scripts/render-openclaw-config.mjs";

const env = {
  HILLA_TELEGRAM_BOT_TOKEN: "123:token",
  TELEGRAM_USER_ID: "987654321",
  PRIMARY_MODEL: "provider/best-general-model",
  ROUTINE_MODEL: "provider/fast-routine-model",
  OPENCLAW_STATE_DIR: ".openclaw/state",
};

const completeEnv = {
  ASSISTANT_TIMEZONE: "Europe/Stockholm",
  OPENCLAW_CONFIG_PATH: ".openclaw/openclaw.json",
  GMAIL_ACCOUNT: "person@example.com",
  GOOGLE_CLOUD_PROJECT: "local-assistant",
  GOOGLE_PUBSUB_TOPIC: "openclaw-gmail",
  GOOGLE_PUBSUB_SUBSCRIPTION: "openclaw-gmail-subscription",
  ...env,
};

const READS_MAIL = ["search_emails", "search_email_ids", "read_email", "read_email_thread", "batch_read_email", "batch_read_email_threads", "list_labels", "list_drafts"];
const READS_MAIL_ONLY = `apps={_default={enabled=false},connector_2128aebfecb84f64a069897515042a44={enabled=true,default_tools_enabled=false,tools={${READS_MAIL.map((name) => `"gmail.${name}"={enabled=true}`).join(",")}}}}`;
const projectRoot = resolve(".");
const renderScriptUrl = pathToFileURL(resolve("scripts/render-openclaw-config.mjs")).href;

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function createTempProjectRoot() {
  const root = mkdtempSync(join(tmpdir(), "openclaw-config-"));
  roots.push(root);
  mkdirSync(join(root, "config"), { recursive: true });
  for (const file of ["config/command-policy.json", "config/agent-access.json"]) copyFileSync(file, join(root, file));
  writeFileSync(
    join(root, "config", "agents.json"),
    `${JSON.stringify(
      [
        {
          id: "personal",
          name: "Personal",
          default: true,
          workspace: ".openclaw/workspace-personal",
          agentDir: ".openclaw/agents/personal/agent",
          promptDir: "agents/personal",
          modelEnv: "PRIMARY_MODEL",
        },
      ],
      null,
      2,
    )}\n`,
  );
  mkdirSync(join(root, "agents/personal"), { recursive: true });
  writeFileSync(join(root, "agents/personal/AGENTS.md"), "# Personal\n\nConfirm-before-action.\n");
  writeFileSync(join(root, "agents/personal/SOUL.md"), "# Soul\n");
  return root;
}

function writeEnvFile(root, values) {
  writeFileSync(
    join(root, ".env"),
    `${Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
  );
}

describe("buildOpenClawConfig", () => {
  it("renders the one agent, which answers the chat", () => {
    const config = buildOpenClawConfig(env, projectRoot);

    assert.equal(config.gateway.mode, "local");
    assert.deepEqual(
      config.agents.list.map((agent) => [agent.id, agent.default, agent.model, agent.thinkingDefault]),
      [["personal", true, { primary: "provider/best-general-model", fallbacks: ["provider/fast-routine-model"] }, "medium"]],
    );
    assert.deepEqual(config.bindings.map(({ agentId }) => agentId), ["personal"]);
    assert.equal(config.stateDir, undefined);
    assert.equal(config.models, undefined);
    assert.equal(config.agents.defaults.model.primary, "provider/best-general-model");
    assert.deepEqual(config.agents.defaults.model.fallbacks, ["provider/fast-routine-model"]);
    assert.deepEqual(Object.keys(config.agents.defaults.models), ["provider/best-general-model", "provider/fast-routine-model"]);
    assert.equal(config.agents.defaults.thinkingDefault, undefined);
  });

  it("follows the registry when there is another agent, and gives each its own model", () => {
    const root = createTempProjectRoot();
    const agentsPath = join(root, "config", "agents.json");
    const [personal] = JSON.parse(readFileSync(agentsPath, "utf8"));
    writeFileSync(agentsPath, JSON.stringify([personal, { ...personal, id: "second", default: false, modelEnv: "SECOND_MODEL", thinkingDefault: "low" }]));
    const { agents } = buildOpenClawConfig({ ...env, SECOND_MODEL: "provider/second-model" }, root);

    assert.deepEqual(
      agents.list.map((agent) => [agent.id, agent.default, agent.model, agent.thinkingDefault]),
      [
        ["personal", true, { primary: "provider/best-general-model", fallbacks: ["provider/fast-routine-model"] }, undefined],
        ["second", false, { primary: "provider/second-model", fallbacks: ["provider/fast-routine-model"] }, "low"],
      ],
    );
    assert.deepEqual(Object.keys(agents.defaults.models), ["provider/best-general-model", "provider/second-model", "provider/fast-routine-model"]);
  });

  it("names the spare model for the agent itself, or none where it is the same", () => {
    // OpenClaw takes an agent's model without a spare of its own as the only one allowed, whatever the defaults say.
    const modelsWith = (more) => {
      const { agents } = buildOpenClawConfig({ ...env, ...more }, projectRoot);
      return [agents.defaults.model, ...agents.list.map(({ model }) => model)];
    };

    for (const model of modelsWith({ PRIMARY_MODEL: "openai/a", ROUTINE_MODEL: "openai/b" })) assert.deepEqual(model, { primary: "openai/a", fallbacks: ["openai/b"] });
    for (const model of modelsWith({ PRIMARY_MODEL: "openai/b", ROUTINE_MODEL: "openai/b" })) assert.deepEqual(model, { primary: "openai/b", fallbacks: [] });
  });

  it("refuses to write a config with an unknown agent thinking level", () => {
    const root = createTempProjectRoot();
    const agentsPath = join(root, "config", "agents.json");
    const agents = JSON.parse(readFileSync(agentsPath, "utf8"));
    agents[0].thinkingDefault = "meduim";
    writeFileSync(agentsPath, `${JSON.stringify(agents, null, 2)}\n`);

    assert.throws(
      () => writeOpenClawConfig(completeEnv, root),
      /Unknown thinkingDefault for agent personal: meduim/,
    );
    assert.equal(existsSync(join(root, ".openclaw/openclaw.json")), false);
  });

  it("enables the runtime plugins used by the assistant", () => {
    const config = buildOpenClawConfig(env, projectRoot);

    assert.equal(config.plugins.entries.codex.enabled, true);
    assert.deepEqual(config.plugins.entries.openai, { enabled: true });
    assert.deepEqual(config.plugins.entries.telegram, { enabled: true });
    assert.deepEqual(config.plugins.entries.duckduckgo, { enabled: true });
    assert.equal(config.plugins.load, undefined);
  });

  it("keeps the Gateway for programs on this Mac, and doesn't announce it to the other devices on the network", () => {
    const root = createTempProjectRoot();
    const before = { gateway: { mode: "local" }, discovery: { mdns: { mode: "minimal" } } };
    mkdirSync(join(root, ".openclaw"));
    writeFileSync(join(root, ".openclaw/openclaw.json"), JSON.stringify(before));

    const config = JSON.parse(readFileSync(writeOpenClawConfig(completeEnv, root), "utf8"));

    assert.deepEqual(config.discovery, { mdns: { mode: "off" } });
    assert.deepEqual(config.gateway, { mode: "local" });
  });

  it("shows every agent only the skills it is meant to use, not the ones installed on this Mac for other tools", () => {
    const shared = ["browser-automation", "gog", "weather"];
    const { defaults, list } = buildOpenClawConfig(env, projectRoot).agents;

    assert.deepEqual(defaults.skills, shared);
    assert.deepEqual(
      list.map(({ id, skills }) => [id, skills]),
      [["personal", ["calendar-planning", "coaching", "contract-renewals", "min-golf", "stock-watch", "travel-deals", ...shared]]],
    );
  });

  it("lists an agent's own skills by the name in the skill, which is what OpenClaw matches", () => {
    const root = createTempProjectRoot();
    const skill = (folder, text) => {
      mkdirSync(join(root, "agents/personal/skills", folder), { recursive: true });
      writeFileSync(join(root, "agents/personal/skills", folder, text === null ? "notes.md" : "SKILL.md"), text ?? "");
    };
    skill("new-skill", "---\nname: new-skill\ndescription: New.\n---\n");
    skill("not-a-skill", null);
    assert.deepEqual(buildOpenClawConfig(env, root).agents.list[0].skills, ["new-skill", "browser-automation", "gog", "weather"]);

    skill("renamed", "---\nname: other-name\ndescription: New.\n---\n");
    assert.throws(() => buildOpenClawConfig(env, root), /agents\/personal\/skills\/renamed\/SKILL\.md.*name: renamed/);
  });

  it("starts Codex without the skills on this Mac, the programmers' guide and the services of the ChatGPT account, and its commands without the shell's startup files", () => {
    const { appServer } = buildOpenClawConfig(env, projectRoot).plugins.entries.codex.config;

    // A startup file such as ~/.zshrc can load a key of its own. Codex would keep
    // it in a saved shell and give it to every command, whatever clearEnv removes.
    assert.deepEqual(appServer.args.slice(0, 15), [
      ...["app-server", "--listen", "stdio://"],
      ...["-c", "skills.include_instructions=false"],
      ...["-c", "project_root_markers=[]"],
      ...["-c", "features.shell_snapshot=false"],
      ...["-c", "allow_login_shell=false"],
      ...["-c", "features.multi_agent_v2={max_concurrent_threads_per_session=1}"],
      ...["-c", READS_MAIL_ONLY],
    ]);
  });

  it("keeps of the connected services only the functions that read mail, each by its name", () => {
    const { except } = JSON.parse(readFileSync("config/agent-access.json", "utf8"));

    assert.deepEqual(except.map(({ service, functions }) => [service, functions]), [["gmail", READS_MAIL]]);
    assert.deepEqual(serviceArgs({ hasServices: false, except }), ["-c", READS_MAIL_ONLY]);
    // Whatever isn't named stays off: another service, and a function that this one gets later.
    assert.match(READS_MAIL_ONLY, /^apps=\{_default=\{enabled=false\},\w+=\{enabled=true,default_tools_enabled=false,/);
  });

  it("leaves out the tools Hilla has no use for, and none of those it works with", () => {
    const { tools } = buildOpenClawConfig(env, projectRoot);

    assert.deepEqual(tools, {
      deny: [
        "gateway",
        "nodes", "canvas", "node_inference", "file_fetch", "file_write", "dir_fetch", "dir_list",
        "skill_workshop",
        "image_generate", "music_generate", "video_generate", "tts",
      ],
    });
    for (const needed of [
      "cron", "message", "heartbeat_respond", "session_status",
      "browser", "web_search", "web_fetch", "image", "pdf",
      "memory_search", "memory_get", "sessions_send", "sessions_spawn", "sessions_history", "sessions_list",
    ]) assert.ok(!tools.deny.includes(needed), needed);
  });

  it("gives the connected services or a tool back when config/agent-access.json says so, and changes nothing else", () => {
    const root = createTempProjectRoot();
    const file = join(root, "config/agent-access.json");
    const access = JSON.parse(readFileSync(file, "utf8"));
    const rendered = (changes) => {
      writeFileSync(file, JSON.stringify({ ...access, ...changes }));
      return buildOpenClawConfig(env, root);
    };
    const now = rendered({});
    const before = structuredClone(now);
    const { appServer } = before.plugins.entries.codex.config;
    const at = appServer.args.indexOf(READS_MAIL_ONLY);
    // Without the exception, all of them are off.
    appServer.args[at] = "features.apps=false";
    assert.deepEqual(rendered({ except: [] }), before);
    assert.deepEqual(rendered({ except: undefined }), before);
    appServer.args.splice(at - 1, 2);
    assert.deepEqual(rendered({ connectedServices: "on" }), before);

    before.tools.deny = [];
    assert.deepEqual(rendered({ connectedServices: "on", toolsLeftOut: [] }), before);
    assert.deepEqual(rendered({ toolsLeftOut: access.toolsLeftOut.map(({ tools, because }) => ({ tools: tools.filter((tool) => tool !== "tts"), because })) }).tools.deny, now.tools.deny.filter((tool) => tool !== "tts"));

    assert.throws(() => rendered({ connectedServices: "yes" }), /"connectedServices" has to be "on" or "off"/);
    const [mail] = access.except;
    for (const except of ["gmail", ["gmail"], [{ ...mail, id: undefined }], [{ ...mail, functions: [] }], [{ ...mail, functions: ['read"={enabled=true},x'] }], [{ ...mail, service: "g.mail" }]]) {
      assert.throws(() => rendered({ except }), /"except" has to be a list/, JSON.stringify(except));
    }
    for (const toolsLeftOut of [undefined, "tts", ["tts"], [{ tools: "tts" }], [{ tools: ["TTS!"] }]]) {
      assert.throws(() => rendered({ toolsLeftOut }), /"toolsLeftOut" has to be a list/, JSON.stringify(toolsLeftOut));
    }
  });

  it("keeps every credential in .env out of the environment of what the agents run", () => {
    const names = Object.keys(parseEnvText(readFileSync(join(projectRoot, ".env.example"), "utf8")));
    const credentials = namedCredentials({ env: Object.fromEntries(names.map((name) => [name, "synthetic-value"])) }).map(([name]) => name);
    const { clearEnv } = buildOpenClawConfig(env, projectRoot).plugins.entries.codex.config.appServer;

    assert.deepEqual([...clearEnv].sort(), credentials.sort());
    assert.ok(credentials.includes("HILLA_TELEGRAM_BOT_TOKEN") && credentials.includes("TODOIST_API_TOKEN"));
  });

  it("leaves memory to the memory helper, which asks before it keeps something sensitive", () => {
    assert.equal(buildOpenClawConfig(env, projectRoot).agents.defaults.compaction.memoryFlush.enabled, false);
  });

  it("loads a local Codex plugin path when configured", () => {
    const config = buildOpenClawConfig(
      {
        ...env,
        OPENCLAW_CODEX_PLUGIN_PATH: "/Users/example/.openclaw/npm/node_modules/@openclaw/codex",
      },
      projectRoot,
    );

    assert.deepEqual(config.plugins.load.paths, [
      "/Users/example/.openclaw/npm/node_modules/@openclaw/codex",
    ]);
  });

  it("routes Telegram main account to the personal agent", () => {
    const config = buildOpenClawConfig(env, projectRoot);

    assert.deepEqual(config.bindings, [
      { agentId: "personal", match: { channel: "telegram", accountId: "main" } },
    ]);
    assert.equal(config.channels.telegram.enabled, true);
    assert.deepEqual(config.channels.telegram.allowFrom, ["987654321"]);
    assert.equal(config.channels.telegram.accounts.main.botToken, "${HILLA_TELEGRAM_BOT_TOKEN}");
  });

  it("keeps Telegram approvals pointed at the same allowlisted user", () => {
    const config = buildOpenClawConfig(env, projectRoot);

    assert.equal(config.channels.telegram.accounts.main.execApprovals.enabled, true);
    assert.deepEqual(config.channels.telegram.accounts.main.execApprovals.approvers, ["987654321"]);
  });

  it("reports missing environment keys when no env values are available", () => {
    const root = createTempProjectRoot();

    assert.throws(
      () => writeOpenClawConfig({}, root),
      /Missing environment keys:/,
    );
  });

  it("rejects config output paths outside .openclaw", () => {
    const root = createTempProjectRoot();
    let error;
    try {
      writeOpenClawConfig({ ...completeEnv, OPENCLAW_CONFIG_PATH: "openclaw.json" }, root);
    } catch (caughtError) {
      error = caughtError;
    }

    assert.ok(error);
    assert.match(error.message, /OPENCLAW_CONFIG_PATH must be a relative path under \.openclaw\//);
    assert.doesNotMatch(error.message, /123:token/);
    assert.equal(existsSync(join(root, "openclaw.json")), false);
  });

  it("rejects config output paths that escape the project root", () => {
    const root = createTempProjectRoot();

    assert.throws(
      () => writeOpenClawConfig({ ...completeEnv, OPENCLAW_CONFIG_PATH: "../openclaw.json" }, root),
      /OPENCLAW_CONFIG_PATH must be a relative path under \.openclaw\//,
    );
  });

  it("rejects absolute config output paths", () => {
    const root = createTempProjectRoot();

    assert.throws(
      () => writeOpenClawConfig({ ...completeEnv, OPENCLAW_CONFIG_PATH: "/tmp/openclaw.json" }, root),
      /OPENCLAW_CONFIG_PATH must be a relative path under \.openclaw\//,
    );
  });

  it("rejects state directories outside .openclaw", () => {
    const root = createTempProjectRoot();

    assert.throws(
      () => writeOpenClawConfig({ ...completeEnv, OPENCLAW_STATE_DIR: "../leaky-state" }, root),
      /OPENCLAW_STATE_DIR must be a relative path under \.openclaw\//,
    );
  });

  it("writes config output under .openclaw when env is complete", () => {
    const root = createTempProjectRoot();
    const outputPath = writeOpenClawConfig(
      { ...completeEnv, OPENCLAW_CONFIG_PATH: ".openclaw/openclaw.json" },
      root,
    );

    assert.equal(outputPath, resolve(root, ".openclaw/openclaw.json"));
    const config = JSON.parse(readFileSync(outputPath, "utf8"));
    assert.equal(config.channels.telegram.accounts.main.botToken, "${HILLA_TELEGRAM_BOT_TOKEN}");
    assert.equal(JSON.stringify(config).includes("123:token"), false);
  });

  it("preserves existing gateway auth tokens when rerendering launchd config", () => {
    const root = createTempProjectRoot();
    const outputPath = resolve(root, ".openclaw/openclaw.json");
    mkdirSync(join(root, ".openclaw"), { recursive: true });
    writeFileSync(
      outputPath,
      `${JSON.stringify(
        {
          gateway: {
            mode: "local",
            auth: {
              mode: "token",
              token: "persisted-gateway-token",
            },
            remote: {
              token: "persisted-gateway-token",
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    writeOpenClawConfig(completeEnv, root);

    const config = JSON.parse(readFileSync(outputPath, "utf8"));
    assert.equal(config.gateway.auth.mode, "token");
    assert.equal(config.gateway.auth.token, "persisted-gateway-token");
    assert.equal(config.gateway.remote.token, "persisted-gateway-token");
  });

  it("copies standing orders into generated agent workspaces", () => {
    const root = createTempProjectRoot();
    writeOpenClawConfig(completeEnv, root);

    assert.equal(
      readFileSync(join(root, ".openclaw/workspace-personal/AGENTS.md"), "utf8"),
      "# Personal\n\nConfirm-before-action.\n",
    );
    assert.equal(readFileSync(join(root, ".openclaw/workspace-personal/SOUL.md"), "utf8"), "# Soul\n");
  });

  it("tells an agent who it is from the repository only, without OpenClaw's own first texts", () => {
    const root = createTempProjectRoot();
    const workspace = join(root, ".openclaw/workspace-personal");
    mkdirSync(workspace, { recursive: true });
    for (const name of ["BOOTSTRAP.md", "HEARTBEAT.md", "IDENTITY.md", "SOUL.md", "TOOLS.md", "USER.md"]) writeFileSync(join(workspace, name), "Make it yours.\n");
    writeOpenClawConfig(completeEnv, root);

    assert.deepEqual(readdirSync(workspace).filter((name) => name.endsWith(".md")).sort(), ["AGENTS.md", "HEARTBEAT.md", "SOUL.md"]);
    assert.equal(readFileSync(join(workspace, "SOUL.md"), "utf8"), "# Soul\n");
    assert.equal(JSON.parse(readFileSync(join(root, ".openclaw/openclaw.json"), "utf8")).agents.defaults.skipBootstrap, true, "so that OpenClaw doesn't write them again");

    const cleanup = join(root, ".openclaw/cleanup");
    const [day] = readdirSync(cleanup);
    const aside = join(cleanup, day, "workspace-personal");
    assert.deepEqual(readdirSync(aside).sort(), ["BOOTSTRAP.md", "IDENTITY.md", "TOOLS.md", "USER.md"], "set aside, in case an agent wrote something of its own there");
    assert.equal(readFileSync(join(aside, "USER.md"), "utf8"), "Make it yours.\n");
  });

  it("keeps every agent from taking turns by itself, also where OpenClaw's old text is, and leaves a task that someone wrote", () => {
    const root = createTempProjectRoot();
    const file = join(root, ".openclaw/workspace-personal/HEARTBEAT.md");
    const render = () => {
      writeOpenClawConfig(completeEnv, root);
      return readFileSync(file, "utf8");
    };
    // What OpenClaw takes for empty: blank lines, headings and comments.
    const onlyComments = /^(?:#[^\n]*\n|\n)+$/;
    assert.match(render(), onlyComments);
    writeFileSync(file, "```markdown\n# Keep this file empty (or with only comments) to skip heartbeat API calls.\n\n# Add tasks below when you want the agent to check something periodically.\n```\n\n## Related\n\n- [Heartbeat config](/gateway/config-agents)\n");
    assert.match(render(), onlyComments);
    for (const theirs of ["<!-- OpenClaw's own -->\n", "- Look at the calendar\n"]) {
      writeFileSync(file, theirs);
      assert.equal(render(), theirs);
    }
  });

  it("reads the default env file from the project root instead of cwd", () => {
    const root = createTempProjectRoot();
    writeEnvFile(root, completeEnv);

    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          `import { writeOpenClawConfig } from ${JSON.stringify(renderScriptUrl)};`,
          `console.log(writeOpenClawConfig(undefined, ${JSON.stringify(root)}));`,
        ].join("\n"),
      ],
      {
        cwd: tmpdir(),
        encoding: "utf8",
        env: {},
      },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), resolve(root, ".openclaw/openclaw.json"));
  });
});

describe("the settings for an OpenClaw past July 2026", () => {
  const version = "2026.11.35";
  const render = (root = projectRoot, more = {}) => buildOpenClawConfig({ ...env, ...more }, root, { version });
  /** The names of all settings. A list counts as one. */
  const names = (value, before = []) => (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0 ? Object.entries(value).flatMap(([name, more]) => names(more, [...before, name])) : [before.join(".")]);

  it("begin with August, and every one before keeps its own", () => {
    const today = buildOpenClawConfig(env, projectRoot);
    for (const older of ["2026.7.1", "2026.7.1-2", "2026.7.31", undefined]) assert.deepEqual(buildOpenClawConfig(env, projectRoot, { version: older }), today, older);
    const { meta: _, ...same } = render();
    for (const later of ["2026.8.0", "2026.8.1", "2026.12.23", "2027.1.2"]) {
      const { meta, ...config } = buildOpenClawConfig(env, projectRoot, { version: later });
      assert.deepEqual([config, meta.lastTouchedVersion], [same, later]);
    }
    assert.notDeepEqual(render(), today);
  });

  // Its doctor takes a config that doesn't say this for one from before, adds a plugin to the list and switches on thirty that aren't on it.
  it("say which version they are for, and that nothing is left to be taken over", () => {
    assert.deepEqual(render().meta, {
      lastTouchedVersion: version,
      migrations: { modelPolicyAllowlist: true, utilityModelSeparation: true, skillWorkshopPlugin: true, skillLibraryToolSplit: true, webhookListeners: true },
    });
  });

  it("say the same as before, in the names that it takes now", () => {
    const root = createTempProjectRoot();
    const file = join(root, "config/agents.json");
    const [personal] = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify([{ ...personal, id: "second", default: false, modelEnv: "SECOND_MODEL", thinkingDefault: "low" }, personal]));
    const values = { SECOND_MODEL: "provider/second-model" };
    const [today, later] = [buildOpenClawConfig({ ...env, ...values }, root), render(root, values)];

    for (const part of ["bindings", "channels", "discovery"]) assert.deepEqual(later[part], today[part], part);
    // The agents have their ids for names, and the one that answers is named apart.
    assert.deepEqual(Object.entries(later.agents.entries), today.agents.list.map(({ id, default: _isDefault, ...agent }) => [id, agent]));
    assert.deepEqual(later.agents.defaults.systemAgent, { agentId: "personal" });
    for (const [name, value] of Object.entries(today.agents.defaults)) assert.deepEqual(later.agents.defaults[name], value, name);
    // Only these may be used, and the spare is one of them.
    assert.deepEqual(later.agents.defaults.modelPolicy, { allow: ["provider/best-general-model", "provider/second-model", "provider/fast-routine-model"] });

    // It refuses these.
    const gone = names(today).filter((name) => !names(later).includes(name));
    assert.deepEqual(gone, ["cron.retry.maxAttempts", "cron.retry.backoffMs", "tools.deny", "plugins.entries.codex.config.appServer.approvalPolicy", "plugins.entries.codex.config.appServer.approvalsReviewer", "plugins.entries.codex.config.appServer.sandbox", "plugins.entries.duckduckgo.enabled", "agents.list"]);
  });

  it("put back what it would do by itself", () => {
    const { plugins, gateway, telemetry, update, models, browser, session, memory, transcripts, cron, tools, agents } = render();
    assert.deepEqual({ gateway, telemetry, update, models, browser, session, memory, transcripts, cron }, {
      gateway: { mode: "local", terminal: { enabled: false }, nodes: { pairing: { sshVerify: false } } },
      telemetry: { enabled: false },
      update: { checkOnStart: false },
      models: { catalogRefresh: { enabled: false } },
      browser: { headless: false, allowSystemProfileImport: false },
      session: { reset: { mode: "daily", atHour: 4 } },
      memory: { search: { rememberAcrossConversations: false } },
      transcripts: { enabled: false },
      cron: { failureAlert: { enabled: false } },
    });
    const { allow, entries } = plugins;
    assert.deepEqual([entries["memory-core"].config.dreaming, entries.codex.config.sessionCatalog], [{ enabled: false }, { enabled: false }]);
    assert.deepEqual([tools.sessions, tools.swarm, agents.defaults.utilityModel, agents.defaults.subagents], [{ visibility: "tree" }, false, "", { delegationMode: "suggest", maxSpawnDepth: 1 }]);
    // A plugin that a later version brings stays off, and each with a setting is among those that are on.
    assert.deepEqual(allow, ["codex", "openai", "telegram", "browser", "memory-core", "web-readability", "document-extract"]);
    for (const name of Object.keys(entries)) assert.ok(allow.includes(name), name);
  });

  it("give the agents the tools of the list and no others, and never by leaving one out", () => {
    const { tools } = render();
    // With one of most others left out, Codex would lose its own commands, and Hilla the check of them.
    assert.deepEqual([tools.deny, tools.allow], [undefined, undefined]);
    const { allow, actions } = tools.gatewayPolicy;
    for (const needed of ["message", "automations", "browser", "web_search", "web_fetch", "pdf", "view_image", "memory_search", "memory_get", "sessions_send", "sessions_spawn", "session_status"]) assert.ok(allow.includes(needed), needed);
    for (const tool of [...loadAgentAccess(projectRoot).toolsLeftOut, "exec", "process", "computer", "secrets"]) assert.ok(!allow.includes(tool), tool);
    assert.equal(new Set(allow).size, allow.length);
    assert.deepEqual(Object.keys(actions), ["message", "automations", "browser", "subagents"]);
    assert.deepEqual(actions.subagents, ["list"]);
  });

  it("take no list of tools that isn't one", () => {
    const root = createTempProjectRoot();
    const file = join(root, "config/agent-access.json");
    const access = JSON.parse(readFileSync(file, "utf8"));
    for (const toolsGiven of [undefined, "message", ["message"], [{ tools: "message" }], [{ tools: [] }], [{ tools: ["Message!"] }], [{ tools: ["message"], actions: "send" }], [{ tools: ["message"], actions: ["send it"] }]]) {
      writeFileSync(file, JSON.stringify({ ...access, toolsGiven }));
      assert.throws(() => render(root), /"toolsGiven" has to be a list/, JSON.stringify(toolsGiven));
    }
  });

  it("are in use only when they were rendered for the OpenClaw that runs", () => {
    const access = loadAgentAccess(projectRoot);
    const today = buildOpenClawConfig(env, projectRoot);
    assert.deepEqual([isInUse(today, access, "2026.7.1-2"), isInUse(today, access, version), isInUse(render(), access, version), isInUse(render(), access, "2026.7.1-2")], [true, false, true, false]);
    assert.equal(isInUse(render(), { ...access, toolsGiven: access.toolsGiven.slice(1) }, version), false);
  });

  it("let Codex ask about each command while the check of them is on, and only then", () => {
    const root = createTempProjectRoot();
    const file = join(root, "config/command-policy.json");
    const policy = JSON.parse(readFileSync(file, "utf8"));
    const at = (now) => {
      writeFileSync(file, JSON.stringify({ ...policy, stage: { now } }));
      return render(root);
    };
    for (const stage of ["watch", "enforce"]) assert.deepEqual(at(stage).tools.exec, { security: "full", ask: "always" }, stage);
    assert.equal(at("off").tools.exec, undefined);
    assert.ok(at("watch").plugins.entries.codex.config.appServer.args.includes("include_permissions_instructions=false"));
  });

  it("make the one who may write in the chat its owner", () => {
    assert.deepEqual(render().commands, { ownerAllowFrom: ["telegram:987654321"] });
  });

  it("are written without the file that keeps an earlier one from turns of its own", () => {
    const root = createTempProjectRoot();
    const heartbeat = join(root, ".openclaw/workspace-personal/HEARTBEAT.md");
    assert.ok(JSON.parse(readFileSync(writeOpenClawConfig(completeEnv, root, { version }), "utf8")).agents.entries.personal);
    assert.equal(existsSync(heartbeat), false);
    writeOpenClawConfig(completeEnv, root);
    assert.equal(existsSync(heartbeat), true);
  });
});
