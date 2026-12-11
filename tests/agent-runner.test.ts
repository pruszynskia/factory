import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Ctx, setup, sh } from "./harness";

// Fake agent CLIs: each logs its arguments (one per line) and the env the runner sets, then prints canned output.
const bin = (c: Ctx, name: string, body: string) => {
  writeFileSync(join(c.dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(c.dir, "bin", name), 0o755);
};
const logArgs = (name: string) =>
  `{ echo "== ${name}"; printf '%s\\n' "$@"; echo "cwd=$PWD"; echo "OPENCODE_CONFIG=\${OPENCODE_CONFIG:-}"; } >>"$FAKE_GH_DIR/agents.log"`;
const agentsLog = (c: Ctx) => {
  const f = join(c.dir, "gh", "agents.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
const fakeClaude = (c: Ctx, out = '{"is_error":false,"result":"done","total_cost_usd":0.5}') =>
  bin(c, "claude", `${logArgs("claude")}\necho '${out}'`);
const fakeCopilot = (c: Ctx, lines: string[], rc = 0, err = "") =>
  bin(
    c,
    "copilot",
    `${logArgs("copilot")}\ncat <<'EOF'\n${lines.join("\n")}\nEOF\n${err ? `echo '${err}' >&2\n` : ""}exit ${String(rc)}`,
  );
const fakeOpencode = (c: Ctx, lines: string[]) =>
  bin(
    c,
    "opencode",
    `${logArgs("opencode")}\n[ -n "\${OPENCODE_CONFIG:-}" ] && cp "$OPENCODE_CONFIG" "$FAKE_GH_DIR/opencode-config.json"\ncat <<'EOF'\n${lines.join("\n")}\nEOF`,
  );
const COPILOT_OUT = [
  '{"type":"session.start","data":{"sessionId":"cp-123456"}}',
  '{"type":"assistant.message","data":{"content":"All done"}}',
];
const OPENCODE_OUT = [
  '{"type":"step_start","sessionID":"ses_abcdef"}',
  '{"type":"text","sessionID":"ses_abcdef","part":{"type":"text","text":"Fixed it"}}',
];
const run = (c: Ctx, body: string, env: Record<string, string> = {}) => {
  mkdirSync(join(c.root, "w"), { recursive: true });
  return sh(c, body, { HOME: c.dir, ...env }); // HOME: factory.sh puts ~/.local/bin (real agent CLIs) first on PATH
};
const call = (role: string, resume = "") =>
  `AGENT_ROLE=${role} run_agent "$ROOT/w" sid-1 sonnet 60 "Read,Edit,Bash(git add *),Bash(git status*),Skill" "do it" ${resume}; echo "rc=$? agent=$LAST_AGENT"; cat "$LAST_OUT"; echo; record_run 7 ${role}`;

describe("choosing an agent per role", () => {
  it("every role runs on claude by default; AGENT_<ROLE> moves one role", () => {
    const c = setup();
    const r = run(c, `for r in $FACTORY_ROLES; do echo "$r=$(agent_for $r)"; done; agents_in_use | tr '\\n' ' '`, {
      AGENT_REVIEW: "copilot",
    });
    expect(r.out).toContain("implement=claude");
    expect(r.out).toContain("review=copilot");
    expect(r.out).toContain("rereview=claude");
    expect(r.out).toContain("claude copilot");
  });
  it("FACTORY_AGENT changes the default for every role", () => {
    const c = setup();
    const r = run(c, `agent_for implement; echo; agent_for pr`, { FACTORY_AGENT: "opencode" });
    expect(r.out.trim().split("\n")).toEqual(["opencode", "opencode"]);
  });
  it("model names: claude keeps them; other agents map them through <AGENT>_MODEL_<name> or <AGENT>_MODEL", () => {
    const c = setup();
    const r = run(
      c,
      `echo "$(agent_model claude sonnet) $(agent_model copilot sonnet) $(agent_model copilot opus) $(agent_model opencode haiku) $(agent_model copilot gpt-5.1)"`,
      { COPILOT_MODEL_sonnet: "gpt-5", COPILOT_MODEL: "gpt-5-mini" },
    );
    expect(r.out.trim()).toBe("sonnet gpt-5 gpt-5-mini haiku gpt-5.1");
  });
  it("an unknown agent fails the run with a clear log line", () => {
    const c = setup();
    const r = run(c, `${call("review")}; cat "$STATE/logs/factory.log" 2>/dev/null`, {
      AGENT_REVIEW: "nope",
    });
    expect(r.out).toContain("rc=2 agent=nope");
  });
});

describe("the Claude Code adapter", () => {
  it("runs claude -p with the session, model, tool lists and JSON output, and keeps its JSON as the result", () => {
    const c = setup();
    fakeClaude(c);
    const r = run(c, call("implement"));
    expect(r.out).toContain("rc=0 agent=claude");
    expect(r.out).toContain('"result":"done"');
    const log = agentsLog(c);
    for (const a of ["-p", "do it", "--session-id", "sid-1", "--model", "sonnet", "--permission-mode", "dontAsk"])
      expect(log).toContain(`\n${a}\n`);
    expect(log).toContain("\nRead,Edit,Bash(git add *),Bash(git status*),Skill\n");
    expect(log).toContain("--output-format\njson");
    expect(log).toContain(`cwd=${join(c.root, "w")}`);
  });
  it("a resumed session uses --resume", () => {
    const c = setup();
    fakeClaude(c);
    run(c, call("implement", "1"));
    expect(agentsLog(c)).toContain("--resume\nsid-1");
  });
  it("records the agent, the time it took and the cost in runs.jsonl", () => {
    const c = setup();
    fakeClaude(c);
    run(c, call("implement"));
    const row = JSON.parse(readFileSync(join(c.root, ".factory", "runs.jsonl"), "utf8").trim()) as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({ ticket: "7", stage: "implement", agent: "claude", est_cost_usd: 0.5 });
    expect(typeof row.secs).toBe("number");
  });
});

describe("the Copilot CLI adapter", () => {
  it("translates the tool lists, normalizes the JSON Lines output and maps the session id", () => {
    const c = setup();
    fakeCopilot(c, COPILOT_OUT);
    const r = run(c, call("review"), { AGENT_REVIEW: "copilot", COPILOT_MODEL_sonnet: "gpt-5" });
    expect(r.out).toContain("rc=0 agent=copilot");
    expect(r.out).toContain('"result": "All done"');
    expect(r.out).toContain('"is_error": false');
    const log = agentsLog(c);
    expect(log).toContain("\n-p\ndo it\n");
    expect(log).toContain("--model\ngpt-5\n");
    expect(log).toContain("--allow-tool\nwrite,shell(git add:*),shell(git status:*)\n");
    expect(log).toContain("--deny-tool\nshell(curl:*),shell(wget:*),shell(git push:*)");
    expect(log).toContain("url");
    expect(log).not.toContain("--resume");
    expect(readFileSync(join(c.root, ".factory", "sessions", "sid-1"), "utf8")).toBe("cp-123456");
  });
  it("a resumed session passes the agent's own session id", () => {
    const c = setup();
    fakeCopilot(c, COPILOT_OUT);
    run(c, `${call("review")}\n${call("review", "1")}`, { AGENT_REVIEW: "copilot" });
    expect(agentsLog(c)).toContain("--resume=cp-123456");
  });
  it("a run with no answer is an error, and a rate limit counts as a limit hit", () => {
    const c = setup();
    fakeCopilot(c, [], 1, "Error: rate limit exceeded, try again later");
    const r = run(c, `${call("review")}\nlimit_hit "$LAST_OUT" && echo LIMIT`, { AGENT_REVIEW: "copilot" });
    expect(r.out).toContain('"is_error": true');
    expect(r.out).toContain("LIMIT");
  });
});

describe("the OpenCode adapter", () => {
  it("writes a deny-first permission config, runs opencode run and maps the session id", () => {
    const c = setup();
    fakeOpencode(c, OPENCODE_OUT);
    const r = run(c, `${call("implement")}\n${call("implement", "1")}`, { FACTORY_AGENT: "opencode" });
    expect(r.out).toContain("rc=0 agent=opencode");
    expect(r.out).toContain('"result": "Fixed it"');
    const log = agentsLog(c);
    expect(log).toContain("\nrun\n--format\njson\n--model\nsonnet\n");
    expect(log).toContain("--session\nses_abcdef");
    const cfg = JSON.parse(readFileSync(join(c.dir, "gh", "opencode-config.json"), "utf8")) as {
      permissions: { action: string; resource: string; effect: string }[];
    };
    const rules = cfg.permissions.map((p) => `${p.effect} ${p.action} ${p.resource}`);
    expect(rules[0]).toBe("deny * *");
    expect(rules).toContain("allow read *");
    expect(rules).toContain("allow edit *");
    expect(rules).toContain("allow shell git add *");
    const allowPush = rules.indexOf("allow shell git add *");
    const denyPush = rules.indexOf("deny shell git push *");
    expect(denyPush).toBeGreaterThan(allowPush); // last match wins: the deny list comes after the allow list
    expect(rules).toContain("deny webfetch *");
  });
});

describe("Claude plan pacing is an add-on", () => {
  it("is on while some role runs on claude, off when none does, and CLAUDE_QUOTA forces it", () => {
    const c = setup();
    const q = (env: Record<string, string>) =>
      run(c, `claude_quota_on && echo ON || echo OFF`, env).out.trim();
    expect(q({})).toBe("ON");
    expect(q({ AGENT_REVIEW: "copilot" })).toBe("ON");
    expect(q({ FACTORY_AGENT: "copilot" })).toBe("OFF");
    expect(q({ FACTORY_AGENT: "copilot", CLAUDE_QUOTA: "on" })).toBe("ON");
    expect(q({ CLAUDE_QUOTA: "off" })).toBe("OFF");
  });
  it("quota_gate never reads the Claude plan when no role runs on claude", () => {
    const c = setup();
    const r = run(c, `claude_quota_gate(){ echo READ; return 1; }\nquota_gate; echo rc=$?`, {
      FACTORY_AGENT: "copilot",
    });
    expect(r.out).not.toContain("READ");
    expect(r.out).toContain("rc=0");
  });
  it("the daily agent-time budget pauses every agent once today's minutes are used", () => {
    const c = setup();
    const r = run(
      c,
      `mkdir -p "$STATE"; for i in 1 2; do jq -nc --argjson t "$(now)" '{ts:$t,secs:1800,agent:"copilot"}' >>"$STATE/runs.jsonl"; done
quota_gate; echo rc=$?; jq -r .why "$STATE/paused.json"`,
      { FACTORY_AGENT: "copilot", MAX_AGENT_MINUTES_DAY: "60" },
    );
    expect(r.out).toContain("rc=1");
    expect(r.out).toContain("today's agent time of 60 min is used");
  });
  it("under the budget, or with it off, quota_gate lets the run start", () => {
    const c = setup();
    const body = `mkdir -p "$STATE"; jq -nc --argjson t "$(now)" '{ts:$t,secs:600}' >>"$STATE/runs.jsonl"; quota_gate; echo rc=$?`;
    expect(run(c, body, { FACTORY_AGENT: "copilot", MAX_AGENT_MINUTES_DAY: "60" }).out).toContain("rc=0");
    expect(run(c, body, { FACTORY_AGENT: "copilot" }).out).toContain("rc=0");
  });
});

describe("preflight checks every agent in use", () => {
  it("a missing agent CLI stops preflight before any call", () => {
    const c = setup();
    fakeClaude(c);
    const r = run(c, `proj_tools_ok(){ :; }; agents_ready; echo rc=$?; tail -n 1 "$STATE/logs/factory.log" 2>/dev/null`, {
      AGENT_REVIEW: "copilot",
    });
    expect(r.out).toContain("rc=1");
  });
  it("each agent in use gets one probe call", () => {
    const c = setup();
    fakeClaude(c);
    fakeCopilot(c, COPILOT_OUT);
    const r = run(c, `agents_ready && agents_probe; echo rc=$?`, { AGENT_REVIEW: "copilot" });
    expect(r.out).toContain("rc=0");
    expect(agentsLog(c)).toContain("== claude");
    expect(agentsLog(c)).toContain("== copilot");
  });
});
