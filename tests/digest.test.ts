import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, setup, sh, ticket, ticketField, type Ctx, factorySource } from "./harness";
import { git } from "./gates-harness";
import { digestEvents, mainTip, mergeRepo, moveMain, notified, squashMerge } from "./merge-harness";
import { readState, stateFile } from "./heal-harness";

const nowSec = () => Math.floor(Date.now() / 1000);
const event = (c: Ctx, kind: string, text: string, issue = "") => {
  mkdirSync(join(c.root, ".factory"), { recursive: true });
  const row = JSON.stringify({ ts: nowSec(), kind, text, issue });
  writeFileSync(
    stateFile(c, "digest-events.jsonl"),
    `${readState(c, "digest-events.jsonl")}${row}\n`,
  );
};
const digest = (c: Ctx, body = "cmd_digest", env: Record<string, string> = {}) =>
  sh(c, `waiting_on_you(){ :; }\n${body}`, env).out;

describe("the daily digest (step 7 and 9 AC7)", () => {
  it("AC7: it lists what merged, reverted, was retried, healed and rescued, one line each", () => {
    const c = setup();
    event(c, "merged", "#12 Add logo upload", "12");
    event(c, "merged", "#14 Export codes", "14");
    event(c, "reverted", "#15: main broke after the merge of PR #77; reverted", "15");
    event(c, "retry", "#16 back in the queue (retry 1 of 3)", "16");
    event(c, "healed", "healed after 1 failed attempt(s): Docker is down");
    event(c, "rescued", "#17 rescued (review): fixed", "17");
    const out = digest(c);
    expect(out).toContain("✅ merged: #12 Add logo upload; #14 Export codes");
    expect(out).toContain("↩️ reverted: #15");
    expect(out).toContain("🔁 retried: #16");
    expect(out).toContain("🩹 healed: healed after 1 failed attempt(s): Docker is down");
    expect(out).toContain("🛟 rescued: #17");
  });
  it("AC7: stuck tickets show their attempt n/3, final ones say so", () => {
    const c = setup();
    ticket(c, 20, { status: "stuck", stuck_attempts: "1" });
    ticket(c, 21, { status: "stuck", stuck_attempts: "3", final: "1" });
    ticket(c, 22, { status: "parked" });
    expect(digest(c)).toContain("🅿️ stuck or parked: #20 attempt 1/3; #21 FINAL; #22 parked;");
  });
  it("AC7: auto-accepted decisions are counted with their issues", () => {
    const c = setup();
    mkdirSync(join(c.root, ".factory"), { recursive: true });
    const rows = [
      { ts: nowSec(), issue: "7", kind: "Refiner proposals", text: "x" },
      { ts: nowSec(), issue: "9", kind: "Refiner proposals", text: "y" },
      { ts: nowSec(), issue: "9", kind: "split", text: "z" },
      { ts: nowSec() - 99999, issue: "1", kind: "split", text: "old" },
    ];
    writeFileSync(
      stateFile(c, "accepted.jsonl"),
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
    writeFileSync(stateFile(c, "digest.last"), String(nowSec() - 3600));
    expect(digest(c)).toContain("🧾 auto-accepted: 2 Refiner proposals (#7 #9), 1 split (#9)");
  });
});

describe("the digest content", () => {
  it("AC7: it shows unreleased migrations, cost and sessions since the last digest, the pause state, and what needs you", () => {
    const c = setup();
    mkdirSync(join(c.root, ".factory"), { recursive: true });
    const run = (ts: number, usd: number) =>
      JSON.stringify({ ts, ticket: "1", stage: "implement", est_cost_usd: usd });
    writeFileSync(
      stateFile(c, "runs.jsonl"),
      [run(nowSec() - 99999, 5), run(nowSec(), 1.25), run(nowSec(), 0.5)].join("\n") + "\n",
    );
    writeFileSync(stateFile(c, "digest.last"), String(nowSec() - 3600));
    writeFileSync(stateFile(c, "PAUSE"), `auto env ${String(nowSec())} Docker is down\n`);
    const out = sh(
      c,
      `unreleased_line(){ echo "🗄 migrations merged, not released (1): x.sql"; }\nwaiting_on_you(){ echo "⏳ briefs to approve: #3"; echo "⏳ stuck tickets: #4"; }\ncmd_digest`,
    ).out;
    expect(out).toContain("🗄 migrations merged, not released (1): x.sql");
    expect(out).toContain("📊 2 Claude sessions, about $1.75; PAUSED (env): Docker is down");
    expect(out).toContain("⏳ needs you: briefs to approve: #3;stuck tickets: #4;");
  });
  it("AC7: it never goes over 12 lines", () => {
    const c = setup();
    for (const k of ["merged", "reverted", "retry", "healed", "rescued", "renamed"])
      event(c, k, `${k} x`);
    for (let n = 1; n <= 9; n++) ticket(c, n, { status: "stuck", stuck_attempts: "1" });
    const out = sh(
      c,
      `unreleased_line(){ echo u; }\nwaiting_on_you(){ for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do echo "⏳ x$i: #$i"; done; }\ncmd_digest`,
    ).out;
    expect(out.trim().split("\n").length).toBeLessThanOrEqual(12);
  });
});

describe("one digest a day", () => {
  const tick = (c: Ctx, env: Record<string, string> = {}) =>
    sh(c, `waiting_on_you(){ :; }; paused_now(){ return 0; }\ncmd_tick`, { STANDARDS: "0", ...env });
  it("AC7: the tick sends it once after DIGEST_HOUR, empties the events, and does not send it again that day", () => {
    const c = setup();
    event(c, "merged", "#12 Logo", "12");
    tick(c, { DIGEST_HOUR: "0" });
    expect(notified(c)).toContain("📋 Factory digest");
    expect(notified(c)).toContain("#12 Logo");
    expect(readState(c, "digest-events.jsonl")).toBe("");
    expect(readState(c, "digest.date").trim()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    tick(c, { DIGEST_HOUR: "0" });
    expect(notified(c).match(/Factory digest/g)).toHaveLength(1);
  });
  it("AC7: before DIGEST_HOUR nothing is sent", () => {
    const c = setup();
    tick(c, { DIGEST_HOUR: "24" });
    expect(notified(c)).toBe("");
  });
  it("AC7: /digest shows it without sending or resetting anything", () => {
    const c = setup();
    event(c, "merged", "#12 Logo", "12");
    expect(digest(c)).toContain("#12 Logo");
    expect(notified(c)).toBe("");
    expect(readState(c, "digest-events.jsonl")).toContain("#12 Logo");
    const bot = readFileSync(resolve("engine/chat/commands.mjs"), "utf8");
    expect(bot).toContain('"digest"]');
    expect(factorySource()).toContain("digest) cmd_digest;;");
  });
});

describe("what still pings at once (step 9, 'Immediate pings remain only for')", () => {
  it("AC7: a merge, a rescue, a parked ticket, a retried stuck ticket and an auto-approval are digest lines, not messages", () => {
    const c = setup();
    sh(
      c,
      `digest_note merged "#1 x"; digest_note rescued "#2 x"; digest_note parked "#3 x"; digest_note retry "#4 x"; digest_note approved "#5 x"; waiting 6 "why"`,
      {},
    );
    expect(notified(c)).toBe("");
    expect(digestEvents(c).trim().split("\n")).toHaveLength(6);
  });
});

const revert = (c: Ctx) => sh(c, "cmd_revert 7; echo rc=$?", { HOME: c.dir, LOCK_WAIT: "0" }).out;
describe("/revert N", () => {
  it("AC8: the merged PR is reverted on main, the issue reopened, the ticket forgets its PR, and it is in the digest", () => {
    const c = setup();
    mergeRepo(c, { status: "done" });
    squashMerge(c, { "feature.txt": "f" });
    const out = revert(c);
    expect(out).toContain("Reverted PR #60 (#7)");
    expect(mainTip(c)).toContain('Revert "feature (#60)"');
    expect(calls(c).some((l) => l.startsWith("issue reopen 7"))).toBe(true);
    expect(ticketField(c, 7, "pr")).toBe("");
    expect(ticketField(c, 7, "status")).toBe("reverted");
    expect(digestEvents(c)).toContain("PR #60 reverted by you");
  });
  it("AC8: it is refused when a migration the PR added is already released, and main is untouched", () => {
    const c = setup();
    mergeRepo(c, { status: "done" });
    squashMerge(c, { "supabase/migrations/20260301000000_x.sql": "--" });
    git(c.root, "push", "-q", "origin", "HEAD:refs/heads/release");
    const tip = mainTip(c);
    const out = revert(c);
    expect(out).toContain("Refused");
    expect(out).toContain("already released: 20260301000000_x.sql");
    expect(mainTip(c)).toBe(tip);
  });
  it("AC8: a migration that is merged but not released can be reverted", () => {
    const c = setup();
    mergeRepo(c, { status: "done" });
    squashMerge(c, { "supabase/migrations/20260301000000_x.sql": "--" });
    expect(revert(c)).toContain("Reverted PR #60");
  });
  it("AC8: a PR without migrations can be reverted after a release", () => {
    const c2 = setup();
    mergeRepo(c2, { status: "done" });
    squashMerge(c2, { "feature.txt": "f" });
    git(c2.root, "push", "-q", "origin", "HEAD:refs/heads/release");
    expect(revert(c2)).toContain("Reverted PR #60");
  });
});

describe("/revert N refusals", () => {
  it("AC8: no merged PR is refused with a reason", () => {
    const c = setup();
    mergeRepo(c, { status: "done", pr: "" });
    expect(revert(c)).toContain("No merged PR found for #7");
  });
  it("AC8: a PR that is not on main any more is refused with a reason", () => {
    const c2 = setup();
    mergeRepo(c2, { status: "done" });
    fixture(c2, "prview-60", { mergeCommit: { oid: "0".repeat(40) } });
    moveMain(c2);
    expect(revert(c2)).toContain("is not on main");
  });
  it("AC8: a run in progress is refused with a reason", () => {
    const c3 = setup();
    mergeRepo(c3, { status: "done" });
    squashMerge(c3, { "feature.txt": "f" });
    const held = 'mkdir -p "$STATE/lock"; echo $$ >"$STATE/lock/pid"; cmd_revert 7; echo rc=$?'; // this shell stands in for a run
    expect(sh(c3, held, { LOCK_CMD_RE: ".", LOCK_WAIT: "0", HOME: c3.dir }).out).toContain(
      "A run is in progress",
    );
  });
  it("AC8: the bot and the dispatcher know /revert N", async () => {
    const { handle } = (await import("../engine/chat/commands.mjs")) as { handle: (m: object, f: object) => { buttons: string[][][] } };
    const calls: string[][] = [];
    const f = { run: (a: string[]) => (calls.push(a), { rc: 0, out: "ok" }), detach: () => {} };
    expect(handle({ text: "revert 12" }, f).buttons[0][0][1]).toBe("yes:revert:12");   // asks first
    handle({ button: "yes:revert:12" }, f);
    expect(calls).toEqual([["revert", "12"]]);
    expect(factorySource()).toContain("approve|changes|answer|unstack|prep|revert)");
  });
  it("AC8: a revert the owner asked for is not counted by the circuit breaker", () => {
    const c = setup();
    mergeRepo(c, { status: "done" });
    squashMerge(c, { "feature.txt": "f" });
    revert(c);
    expect(readState(c, "reverts.log")).toBe("");
    expect(notified(c)).toBe("");
  });
});
