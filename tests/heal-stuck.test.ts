import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, sh, ticket, ticketField, type Ctx } from "./harness";
import { git, put } from "./gates-harness";
import { notified } from "./merge-harness";
import { readState } from "./heal-harness";

const M = "supabase/migrations/";
const hour = 3600;
const nowSec = () => Math.floor(Date.now() / 1000);

/** A worktree on branch agent/4 whose origin/main already holds `main` migrations; the branch then adds `own`. */
function dupRepo(c: Ctx, main: string[], own: Record<string, string>, commit = true) {
  const wt = c.wt(4);
  git(c.dir, "init", "-q", "-b", "main", "wt-init");
  const root = join(c.dir, "wt-init");
  put(root, Object.fromEntries(main.map((f) => [`${M}${f}`, "-- main"])));
  put(root, { "a.txt": "a" });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "main");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "checkout", "-q", "-b", "agent/4");
  put(root, own);
  if (commit) {
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "branch");
  }
  return { wt: root, linked: wt };
}
const files = (wt: string) => readdirSync(join(wt, M)).sort();
const stub =
  'ensure_docker(){ return 0; }; db_applied(){ :; }; supabase(){ echo "supabase $*" >>"$STATE/sb"; }';

describe("a duplicate migration version is renamed, never a pause", () => {
  const V = "20261108100000";
  it("AC3: the branch's own committed migration gets a version after every existing one", () => {
    const c = setup();
    const { wt } = dupRepo(c, [`${V}_main.sql`], { [`${M}${V}_mine.sql`]: "-- mine" });
    const r = sh(c, `${stub}\ndb_sync "${wt}"; echo rc=$?`, {});
    expect(r.out).toContain("rc=2");
    const names = files(wt);
    expect(names).toContain(`${V}_main.sql`);
    expect(names).not.toContain(`${V}_mine.sql`);
    const renamed = names.find((n) => n.endsWith("_mine.sql")) ?? "";
    expect(Number(renamed.split("_")[0])).toBeGreaterThan(Number(V));
    expect(git(wt, "log", "-1", "--format=%s")).toContain(`renumber migration ${V}`);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(readState(c, "digest-events.jsonl")).toContain("renamed");
  });
  it("AC3: an uncommitted own migration is renamed too, and the content survives", () => {
    const c = setup();
    const { wt } = dupRepo(c, [`${V}_main.sql`], { [`${M}${V}_mine.sql`]: "-- mine" }, false);
    sh(c, `${stub}\ndb_sync "${wt}"`);
    const renamed = files(wt).find((n) => n.endsWith("_mine.sql")) ?? "";
    expect(renamed).not.toBe("");
    expect(readFileSync(join(wt, M, renamed), "utf8")).toBe("-- mine");
  });
  it("AC3: the new version is later than a migration main gained after this one", () => {
    const c = setup();
    const { wt } = dupRepo(c, [`${V}_main.sql`, "20991231235959_future.sql"], {
      [`${M}${V}_mine.sql`]: "--",
    });
    sh(c, `${stub}\ndb_sync "${wt}"`);
    expect(
      files(wt)
        .find((n) => n.endsWith("_mine.sql"))
        ?.startsWith("20991231235960"),
    ).toBe(true);
  });
  it("AC3: prep_ticket carries on after the rename: no PAUSE, the local database is reset", () => {
    const c = setup();
    const { wt } = dupRepo(c, [`${V}_main.sql`], { [`${M}${V}_mine.sql`]: "--" });
    ticket(c, 4, { status: "active" });
    const body = `${stub}\nwt_of(){ echo "${wt}"; }; refresh_base(){ return 0; }; env_files(){ return 0; }\nprep_ticket 4; echo rc=$?`;
    const r = sh(c, body);
    expect(r.out).toContain("rc=2");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(false);
    expect(readState(c, "sb")).toContain("supabase db reset");
  });
  it("AC3: when none of the migrations is this branch's own nothing is renamed and nothing pauses", () => {
    const c = setup();
    const { wt } = dupRepo(c, [`${V}_a.sql`, `${V}_b.sql`], { "other.txt": "x" });
    expect(sh(c, `${stub}\ndb_sync "${wt}"; echo rc=$?`).out).toContain("rc=1");
    expect(files(wt)).toEqual([`${V}_a.sql`, `${V}_b.sql`]);
  });
});

const stuck = (c: Ctx, n: number, f: Record<string, string> = {}) => {
  ticket(c, n, {
    status: "stuck",
    reason: "stage review failed (code 62): x",
    stuck_at: String(nowSec()),
    stuck_main: "aaa",
    stuck_attempts: "0",
    rescued: "review",
    ...f,
  });
};
const retry = (c: Ctx, main = "aaa") => sh(c, `main_sha(){ echo ${main}; }\nretry_stuck`);
describe("stuck tickets are retried, then final", () => {
  it("AC4: main moved: the ticket is retried with a fresh rescue budget", () => {
    const c = setup();
    stuck(c, 5);
    retry(c, "bbb");
    expect(ticketField(c, 5, "status")).toBe("active");
    expect(ticketField(c, 5, "stuck_attempts")).toBe("1");
    expect(ticketField(c, 5, "rescued")).toBe("");
    expect(readState(c, "digest-events.jsonl")).toContain("retry 1 of 3");
  });
  it("AC4: 20 hours passed with main unchanged: retried; 19 hours: left alone", () => {
    const c = setup();
    stuck(c, 5, { stuck_at: String(nowSec() - 20 * hour - 5) });
    stuck(c, 6, { stuck_at: String(nowSec() - 19 * hour) });
    retry(c);
    expect(ticketField(c, 5, "status")).toBe("active");
    expect(ticketField(c, 6, "status")).toBe("stuck");
  });
  it("AC4: after STUCK_MAX_ATTEMPTS retries the ticket is final and is not touched again", () => {
    const c = setup();
    stuck(c, 5, { stuck_attempts: "3" });
    retry(c, "bbb");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(ticketField(c, 5, "final")).toBe("1");
    retry(c, "ccc");
    expect(ticketField(c, 5, "stuck_attempts")).toBe("3");
  });
  it("AC4: tickets waiting for information, and final ones, are never retried", () => {
    const c = setup();
    stuck(c, 5, { reason: "blocked: needs the owner" });
    stuck(c, 6, { reason: "brief has no numbered acceptance criteria (AC1)" });
    stuck(c, 7, { final: "1" });
    retry(c, "bbb");
    for (const n of [5, 6, 7]) expect(ticketField(c, n, "status")).toBe("stuck");
  });
});

describe("stuck tickets: the clock and the pings", () => {
  it("AC4: a ticket stuck before this existed starts its clock instead of being retried at once", () => {
    const c = setup();
    stuck(c, 5, { stuck_at: "", stuck_main: "" });
    retry(c, "bbb");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(Number(ticketField(c, 5, "stuck_at"))).toBeGreaterThan(0);
  });
  it("AC4: getting stuck records the clock; a retry's failure counts, and only the last one pings you", () => {
    const c = setup();
    ticket(c, 5, { status: "active", stuck_attempts: "1" });
    sh(c, "mark_stuck 5 'stage checks failed (code 50): x'");
    expect(ticketField(c, 5, "stuck_at")).not.toBe("");
    expect(ticketField(c, 5, "final")).toBe("");
    expect(notified(c)).toBe("");
    expect(readState(c, "digest-events.jsonl")).toContain("will be retried");
    ticket(c, 6, { status: "active", stuck_attempts: "3" });
    sh(c, "mark_stuck 6 'stage checks failed (code 50): x'");
    expect(ticketField(c, 6, "final")).toBe("1");
    expect(notified(c)).toContain("#6 stuck");
  });
  it("AC4: when you unstack a ticket it gets a new set of retries", () => {
    const c = setup();
    stuck(c, 5, { stuck_attempts: "3", final: "1" });
    sh(c, "unstack 5");
    expect(ticketField(c, 5, "stuck_attempts")).toBe("");
    expect(ticketField(c, 5, "final")).toBe("");
  });
});

describe("stuck in a row", () => {
  const stubs = `preflight(){ return 0; }; paused_now(){ return 1; }; sweep_waiting(){ :; }; close_done_parents(){ :; }
unstack_tickets(){ :; }; retry_stuck(){ :; }; rescue_stuck(){ return 0; }; approve_ready(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }
quota_gate(){ return 0; }; requeue_waiting(){ :; }; mkdir -p "$STATE"
heal_env(){ echo "heal" >>"$ROOT/log"; return 0; }
next_ticket(){ local n; n="$(head -n 1 "$ROOT/queue")"; [ -n "$n" ] && sed -i.bak 1d "$ROOT/queue"; echo "$n"; }
do_ticket(){ echo "build $1" >>"$ROOT/log"; return 30; }
printf '1\\n2\\n3\\n4\\n5\\n' >"$ROOT/queue"`;
  it("AC5: the second stuck ticket runs heal_env and the run goes on; the third pauses automatically", () => {
    const c = setup();
    sh(c, `${stubs}\ncmd_run`);
    expect(readFileSync(join(c.root, "log"), "utf8").trim().split("\n")).toEqual([
      "build 1",
      "build 2",
      "heal",
      "build 3",
    ]);
    expect(readState(c, "PAUSE")).toContain("auto env");
    expect(readState(c, "PAUSE")).toContain("three tickets in a row got stuck");
    expect(existsSync(join(c.root, ".factory", "run.json"))).toBe(true);
    expect(notified(c)).toBe("");
  });
});

describe("the lock belongs to a live factory.sh", () => {
  const holder = (c: Ctx) => {
    const p = spawn("sleep", ["30"], { stdio: "ignore" });
    sh(c, `mkdir -p "$STATE/lock"`);
    writeFileSync(join(c.root, ".factory", "lock", "pid"), String(p.pid));
    return p;
  };
  it("AC6: a live process that is not factory.sh does not hold the lock: it is taken over", () => {
    const c = setup();
    const p = holder(c);
    try {
      const out = sh(c, 'acquire_lock; echo rc=$?; cat "$STATE/lock/pid"', { LOCK_WAIT: "0" }).out;
      expect(out).toContain("rc=0");
      expect(out).not.toContain(String(p.pid));
    } finally {
      p.kill();
    }
  });
  it("AC6: a live factory.sh does hold it", () => {
    const c = setup();
    const p = holder(c);
    try {
      expect(
        sh(c, "acquire_lock; echo rc=$?", { LOCK_CMD_RE: "sleep", LOCK_WAIT: "0" }).out,
      ).toContain("rc=1");
      expect(sh(c, "cmd_canrun; echo rc=$?", { LOCK_CMD_RE: "sleep" }).out).toContain("rc=1");
    } finally {
      p.kill();
    }
  });
  it("AC6: the tick and canrun treat a recycled pid as no lock", () => {
    const c = setup();
    const p = holder(c);
    try {
      const out = sh(c, "cmd_canrun; echo rc=$?").out;
      expect(out).toContain("rc=0");
      expect(out).not.toContain("already in progress");
    } finally {
      p.kill();
    }
  });
  it("AC6: lock_alive is false for a dead pid and for no lock at all", () => {
    const c = setup();
    sh(c, `mkdir -p "$STATE/lock"; echo 999999 >"$STATE/lock/pid"`);
    expect(sh(c, "lock_alive && echo alive || echo stale").out.trim()).toBe("stale");
    expect(sh(c, 'rm -rf "$STATE/lock"; lock_alive && echo alive || echo stale').out.trim()).toBe(
      "stale",
    );
  });
});
