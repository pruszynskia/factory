import { describe, expect, it } from "vitest";
import { setup } from "./harness";
import { bins, gates, repo } from "./gates-harness";

const M = "supabase/migrations/";
const before = { [`${M}20260101000000_a.sql`]: "--", [`${M}20260301000000_b.sql`]: "-- b" };
const run = (after: Record<string, string>, removed: string[] = [], base = before) => {
  const c = setup();
  bins(c);
  return gates(c, repo(c, base, after, removed));
};
const dupBase = { ...before, [`${M}20260301000000_c.sql`]: "-- c" };

describe("gates.sh keeps migrations append-only", () => {
  it("AC3: editing an existing migration fails", () => {
    const r = run({ [`${M}20260101000000_a.sql`]: "-- edited" });
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `FAIL: existing migration ${M}20260101000000_a.sql was changed or deleted`,
    );
  });
  it("AC3: deleting an existing migration fails", () => {
    const r = run({}, [`${M}20260101000000_a.sql`]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("was changed or deleted");
  });
  it("deleting a migration that main holds byte-for-byte in another file passes", () => {
    const base = { ...before, [`${M}20260401000000_a_copy.sql`]: "--" };
    expect(run({}, [`${M}20260401000000_a_copy.sql`], base).code).toBe(0);
  });
  it("deleting a migration whose twin differs by a byte fails", () => {
    const base = { ...before, [`${M}20260401000000_a_copy.sql`]: "-- " };
    const r = run({}, [`${M}20260401000000_a_copy.sql`], base);
    expect(r.code).toBe(1);
    expect(r.out).toContain("was changed or deleted");
  });
  it("AC3: a new migration that sorts before main's newest fails", () => {
    const r = run({ [`${M}20260201000000_c.sql`]: "--" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("is not newer than the newest on main (20260301000000)");
  });
  it("AC3: a new migration with the same version as main's newest fails", () => {
    expect(run({ [`${M}20260301000000_c.sql`]: "--" }).code).toBe(1);
  });
  it("AC3: a new, later migration passes", () => {
    const r = run({ [`${M}20260401000000_c.sql`]: "--" });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("FAIL");
  });
  it("renaming a migration whose version is duplicated on main to a later version passes", () => {
    const r = run({ [`${M}20260401000000_c.sql`]: "-- c" }, [`${M}20260301000000_c.sql`], dupBase);
    expect(r.out).not.toContain("FAIL");
    expect(r.code).toBe(0);
  });
  it("renaming a duplicated migration while editing it fails", () => {
    const r = run(
      { [`${M}20260401000000_c.sql`]: "-- edited" },
      [`${M}20260301000000_c.sql`],
      dupBase,
    );
    expect(r.out).toContain("was changed or deleted");
  });
  it("renaming a migration whose version is not duplicated fails", () => {
    const r = run({ [`${M}20260401000000_a.sql`]: "--" }, [`${M}20260101000000_a.sql`]);
    expect(r.out).toContain("was changed or deleted");
  });
  it("renaming a duplicated migration to a version not newer than main's fails", () => {
    const r = run({ [`${M}20260201000000_c.sql`]: "-- c" }, [`${M}20260301000000_c.sql`], dupBase);
    expect(r.out).toContain("is not newer than the newest on main");
  });
});
