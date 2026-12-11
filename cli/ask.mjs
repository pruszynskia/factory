// Questions for init. With --yes, or without a terminal, every question takes its flag or its default.
import { createInterface } from "node:readline/promises";

export function asker(opts) {
  const auto = opts.yes || !process.stdin.isTTY;
  const rl = auto ? null : createInterface({ input: process.stdin, output: process.stdout });
  const log = (s) => process.stdout.write(`${s}\n`);
  return {
    /** free text; `flag` is the --option that answers it */
    async text(question, def = "", flag) {
      if (flag && opts[flag] !== undefined) return String(opts[flag] === true ? "" : opts[flag]);
      if (auto) return def;
      const a = (await rl.question(`${question}${def ? ` [${def}]` : ""}: `)).trim();
      return a || def;
    },
    /** one of choices (array of [value, label]) */
    async pick(question, choices, def, flag) {
      if (flag && opts[flag] !== undefined) return check(String(opts[flag]), choices, flag);
      if (auto) return def;
      log(question);
      choices.forEach(([v, l], i) => log(`  ${String(i + 1)}) ${l}${v === def ? " (default)" : ""}`));
      for (;;) {
        const a = (await rl.question("> ")).trim();
        if (!a) return def;
        const byNum = choices[Number(a) - 1];
        const hit = byNum ? byNum[0] : choices.find(([v]) => v === a)?.[0];
        if (hit) return hit;
        log(`Pick 1-${String(choices.length)}.`);
      }
    },
    async yes(question, def, flag) {
      if (flag && opts[flag] !== undefined) return opts[flag] === true || /^(1|y|yes|true)$/i.test(String(opts[flag]));
      if (auto) return def;
      const a = (await rl.question(`${question} [${def ? "Y/n" : "y/N"}]: `)).trim();
      return a ? /^y/i.test(a) : def;
    },
    close() {
      rl?.close();
    },
  };
}

function check(v, choices, flag) {
  if (choices.some(([c]) => c === v)) return v;
  throw new Error(`--${flag} must be one of: ${choices.map(([c]) => c).join(", ")}`);
}
