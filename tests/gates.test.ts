import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup } from "./harness";
import { bins, gates, repo } from "./gates-harness";

const stackRepo = (
  c: ReturnType<typeof setup>,
  after: Record<string, string> = { "a.txt": "a" },
) => {
  bins(c);
  return repo(
    c,
    { "supabase/config.toml": "", "supabase/migrations/20260101000000_a.sql": "--" },
    after,
  );
};
const idx = (calls: string[], s: string) => calls.findIndex((l) => l.startsWith(s));

describe("gates.sh runs every gate", () => {
  it("AC1: secret scan, allowlist, check, db reset, lint, pgTAP, test, then the changed e2e spec", () => {
    const c = setup();
    const wt = stackRepo(c, { "tests/e2e/a.spec.ts": "x" });
    const r = gates(c, wt);
    expect(r.code).toBe(0);
    expect(r.out).toContain("GATES PASSED");
    const order = [
      "pnpm check",
      "supabase status",
      "supabase db reset",
      "supabase db lint --fail-on error",
      "supabase test db",
      "pnpm test",
      "pnpm exec playwright test tests/e2e/a.spec.ts",
    ].map((s) => idx(r.calls, s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("waits for STACK_READY_FILE, then checks the stack anyway when it never appears", () => {
    const c = setup();
    const r = gates(c, stackRepo(c), {
      STACK_READY_FILE: join(c.dir, "never"),
      GATES_T_STACK: "1",
    });
    expect(r.out).toContain("stack start did not finish within 1s");
    expect(r.calls.some((l) => l.includes("supabase status"))).toBe(true);
  });
  it("AC1: a secret-like string in the diff fails and is not printed", () => {
    const c = setup();
    const key = "AKIA" + "ABCDEFGHIJKLMNOP";
    const r = gates(c, stackRepo(c, { "a.txt": key }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAIL: secret-like string in diff");
    expect(r.out).not.toContain(key);
  });
  it("AC1: a new dependency off the allowlist fails, an allowed one passes", () => {
    const c = setup();
    const bad = gates(
      c,
      stackRepo(c, { "package.json": '{"dependencies":{"zod":"1","evil-pkg":"1"}}' }),
    );
    expect(bad.out).toContain("FAIL: dependency 'evil-pkg' is not on the allowlist");
    const c2 = setup();
    const ok = gates(
      c2,
      stackRepo(c2, { "package.json": '{"dependencies":{"zod":"1","vitest":"1"}}' }),
    );
    expect(ok.out).not.toContain("not on the allowlist");
  });
  it("AC1: an e2e spec that fails once and passes on rerun is reported FLAKY, not hidden", () => {
    const c = setup();
    const r = gates(c, stackRepo(c, { "tests/e2e/a.spec.ts": "x" }), {
      FAIL_ONCE: "exec playwright",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("FLAKY: e2e failed once, passed on rerun");
  });
  it("AC1: no e2e run when no spec changed, or when an earlier gate failed", () => {
    const c = setup();
    expect(gates(c, stackRepo(c)).calls.some((l) => l.includes("playwright"))).toBe(false);
    const c2 = setup();
    const r = gates(c2, stackRepo(c2, { "tests/e2e/a.spec.ts": "x" }), { FAIL_ON: "check" });
    expect(r.code).toBe(1);
    expect(r.calls.some((l) => l.includes("playwright"))).toBe(false);
  });
});

describe("gates.sh e2e mode (CI cost control)", () => {
  const spec = { "tests/e2e/a.spec.ts": "x" };
  it("GATES_E2E=high skips specs unless a high-risk path changed", () => {
    const c = setup();
    const r = gates(c, stackRepo(c, spec), { GATES_E2E: "high" });
    expect(r.calls.some((l) => l.includes("playwright"))).toBe(false);
    const c2 = setup();
    const risky = { ...spec, "src/features/billing/a.ts": "x" };
    expect(gates(c2, stackRepo(c2, risky), { GATES_E2E: "high" }).calls.join()).toContain(
      "playwright",
    );
  });
  it("GATES_E2E=none never runs specs", () => {
    const c = setup();
    expect(gates(c, stackRepo(c, spec), { GATES_E2E: "none" }).calls.join()).not.toContain(
      "playwright",
    );
  });
});
