import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, gitEnv, setup, sh, ticket, type Ctx } from "./harness";

// factory.sh ask: free text from the chat runs the agent with write access, on a chat/<id> branch or a ticket's branch.
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();

function repo(): Ctx {
  const c = setup();
  git(c.dir, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(c.dir, "clone", "-q", "origin.git", "root");
  git(c.root, "checkout", "-q", "-b", "main");
  writeFileSync(join(c.root, "a.txt"), "a\n");
  git(c.root, "add", "-A");
  git(c.root, "commit", "-qm", "init");
  git(c.root, "push", "-q", "-u", "origin", "main");
  return c;
}

// the agent: commits when asked to change something, answers either way
const STUBS = (c: Ctx) => `
quota_gate(){ return 0; }; proj_install(){ :; }; with_timeout(){ shift; "$@"; }
chat_reply(){ echo "REPLY[$1]\${CHAT_BUTTONS:+ BUTTONS:$CHAT_BUTTONS}: $(printf '%s' "$2" | scrub)" >>"${c.dir}/replies"; }
run_agent(){
  echo "$1|$2|$7" >>"${c.dir}/agent"; echo "$5" >"${c.dir}/allowed"; LAST_AGENT=claude; LAST_SECS=1; LAST_OUT="${c.dir}/out.json"
  if printf '%s' "$6" | grep -q 'fix'; then echo fixed >>"$1/a.txt"; git -C "$1" commit -qam "fix: the thing"; fi
  printf '{"is_error":false,"result":"Done. token xoxb-1234567890-abcdefghij","total_cost_usd":0}' >"$LAST_OUT"; return 0
}
gh(){ if [ "$1 $2" = "pr create" ]; then echo https://github.com/o/r/pull/77; else command gh "$@"; fi; }
ask_gates(){ echo "== ok" >"$3"; }
`;
const ask = (c: Ctx, key: string, text: string) => {
  const f = join(c.dir, `msg-${key.replace(/[^\w.-]/g, "_")}`);
  writeFileSync(f, text);
  return sh(c, `${STUBS(c)}\ncmd_ask --thread ${key} --file "${f}"; echo rc=$?`, { CHECKS_TIMEOUT: "60" });
};
const replies = (c: Ctx) => (existsSync(join(c.dir, "replies")) ? readFileSync(join(c.dir, "replies"), "utf8") : "");
const agentCalls = (c: Ctx) => readFileSync(join(c.dir, "agent"), "utf8").trim().split("\n");

describe("chat agent", () => {
  it("a question gets an answer and no PR; secrets in the reply are redacted", () => {
    const c = repo();
    expect(ask(c, "100.1", "what does a.txt hold?").out).toContain("rc=0");
    expect(replies(c)).toContain("REPLY[100.1]: Done. token [redacted]");
    expect(replies(c)).not.toContain("PR #");
  });
  it("a change is committed on a chat branch, pushed, opened as a PR with a Merge button", () => {
    const c = repo();
    ask(c, "200.1", "please fix the typo in a.txt");
    const r = replies(c);
    expect(r).toContain("PR #77");
    expect(r).toContain('BUTTONS:[["🔀 Merge PR #77","mergepr:77"],["🔗 Open PR #77","https://github.com/');
    const branch = git(join(c.dir, "origin.git"), "branch", "--list", "chat/*").replace("*", "").trim();
    expect(branch).toMatch(/^chat\/\d{8}-\d{6}$/);
  });
  it("a reply in the same thread resumes the same session in the same worktree", () => {
    const c = repo();
    ask(c, "300.1", "what is in a.txt?");
    ask(c, "300.1", "now fix it");
    const [first, second] = agentCalls(c);
    expect(second.split("|")[0]).toBe(first.split("|")[0]);   // same worktree
    expect(second.split("|")[1]).toBe(first.split("|")[1]);   // same session
    expect(second.split("|")[2]).toBe("1");                   // resumed
  });
  it("naming a stuck ticket works on that ticket's branch and points to unstack", () => {
    const c = repo();
    git(c.root, "worktree", "add", "-q", "-b", "agent/7", c.wt(7), "origin/main");
    ticket(c, 7, { status: "stuck" });
    ask(c, "400.1", "fix #7 so the test passes");
    expect(agentCalls(c)[0].split("|")[0]).toBe(c.wt(7));
    expect(replies(c)).toContain("Pushed to agent/7. Tap Retry");
    expect(git(join(c.dir, "origin.git"), "log", "--oneline", "agent/7")).toContain("fix: the thing");
  });
  it("one message at a time per thread", () => {
    const c = repo();
    sh(c, 'mkdir -p "$STATE/chat/convo/500.1.lock"');
    ask(c, "500.1", "anything");
    expect(replies(c)).toContain("Still working on your last message");
  });
  it("can read issues, PRs and CI with gh, but not merge, close or push", () => {
    const c = repo();
    ask(c, "100.9", "which tickets are open?");
    const allowed = readFileSync(join(c.dir, "allowed"), "utf8");
    for (const t of ["Bash(gh issue list*)", "Bash(gh pr view*)", "Bash(gh pr checks*)", "Bash(gh run view*)"]) expect(allowed).toContain(t);
    expect(allowed).not.toMatch(/gh pr merge|gh issue close|git push|gh api/);
  });
  it("rejects a thread key that could leave the chat folder", () => {
    const c = repo();
    expect(ask(c, "../x", "hi").out).toContain("usage:");
  });
});

describe("mergepr", () => {
  it("merges only when every check is green", () => {
    const c = setup();
    const gh = (rollup: object[]) =>
      "gh(){ case \"$1 $2\" in \"pr view\") jq -r \"${@: -1}\" <<<'" + JSON.stringify({ statusCheckRollup: rollup }) + "';; \"pr merge\") echo merged >>\"" + c.dir + "/merged\";; esac; }";
    expect(sh(c, `${gh([{ name: "ci", conclusion: "FAILURE" }])}\ncmd_mergepr 5`).out).toContain("not ready: ci");
    expect(existsSync(join(c.dir, "merged"))).toBe(false);
    expect(sh(c, `${gh([{ name: "ci", conclusion: "SUCCESS" }])}\ncmd_mergepr 5`).out).toContain("PR #5 merged");
  });
});

describe("pick (the chat's ticket pickers)", () => {
  it("lists N<TAB>title for briefs, stuck tickets and merged factory PRs; refuses an unknown kind", () => {
    const c = setup();
    fixture(c, "list-brief-ready", [{ number: 12, title: "Add logo (agent)" }]);
    fixture(c, "list-agent:stuck", [{ number: 7, title: "Fix login" }]);
    fixture(c, "prs-", [{ title: "feat: logo", headRefName: "agent/12" }, { title: "chat fix", headRefName: "chat/1" }]);
    expect(sh(c, "cmd_pick approve").out.trim()).toBe("12\tAdd logo");
    expect(sh(c, "cmd_pick unstack").out.trim()).toBe("7\tFix login");
    expect(sh(c, "cmd_pick revert").out.trim()).toBe("12\tfeat: logo");
    expect(sh(c, "cmd_pick nope; echo rc=$?").out).toContain("rc=2");
  });
});
