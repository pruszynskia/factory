import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, setup, sh, ticket, ticketField } from "./harness";

describe("stuck tickets", () => {
  it("unstack reactivates the ticket, clears the blocked file and swaps labels", () => {
    const c = setup();
    ticket(c, 4, { status: "stuck", reason: "blocked: need a decision" });
    mkdirSync(c.wt(4), { recursive: true });
    writeFileSync(join(c.wt(4), ".factory-blocked.md"), "need a decision");
    expect(sh(c, "unstack 4").code).toBe(0);
    expect(ticketField(c, 4, "status")).toBe("active");
    expect(ticketField(c, 4, "reason")).toBe("");
    expect(existsSync(join(c.wt(4), ".factory-blocked.md"))).toBe(false);
    expect(calls(c)[0]).toContain("--remove-label agent:stuck --add-label agent:working");
  });
  it("unstack refuses a ticket that is not stuck", () => {
    const c = setup();
    ticket(c, 4, { status: "waiting" });
    expect(sh(c, "unstack 4").code).toBe(1);
    expect(ticketField(c, 4, "status")).toBe("waiting");
  });
  it("unstack_tickets resumes tickets whose agent:stuck label you removed, not the others", () => {
    const c = setup();
    ticket(c, 5, { status: "stuck", reason: "checks failed" });
    ticket(c, 6, { status: "stuck", reason: "blocked: question" });
    fixture(c, "view-5", { labels: [] });
    fixture(c, "view-6", { labels: [{ name: "agent:stuck" }] });
    sh(c, "unstack_tickets");
    expect(ticketField(c, 5, "status")).toBe("active");
    expect(ticketField(c, 6, "status")).toBe("stuck");
  });
});
