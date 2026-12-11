import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = resolve("engine");
const CAP = 300;
const codeLines = (text: string): number =>
  text.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#")).length;

describe("factory scripts stay small", () => {
  it("AC1: every factory shell script is within 300 code lines", () => {
    const files = [
      ...readdirSync(DIR).filter((f) => f.endsWith(".sh")),
      ...readdirSync(join(DIR, "modules")).map((f) => `modules/${f}`),
      ...readdirSync(join(DIR, "agents")).map((f) => `agents/${f}`),
    ];
    const big = files
      .map((f) => ({ f, n: codeLines(readFileSync(join(DIR, f), "utf8")) }))
      .filter((x) => x.n > CAP);
    expect(big).toEqual([]);
  });
});
