import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach } from "vitest";

// Sources engine/factory.sh with FACTORY_SOURCE_ONLY=1 and a fake `gh` that answers from fixture files,
// so the run/queue/approve logic is tested without GitHub, Claude or Telegram.
const SCRIPT = resolve("engine/factory.sh");
/** The example project profile the tests run the engine against. */
export const PROJECT = resolve("examples/nextjs-supabase/project");

/** The entry script plus every module and project hook it sources: for tests that assert on the script text. */
export function factorySource(): string {
  const read = (dir: string) => {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".sh") || f.endsWith(".env"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8"));
  };
  return [readFileSync(SCRIPT, "utf8"), ...read(resolve("engine/modules")), ...read(PROJECT)].join("\n");
}
const FAKE_GH = `#!/usr/bin/env bash
d="$FAKE_GH_DIR"; echo "$*" >>"$d/calls.log"
args=("$@"); expr=""; label=""; head=""
for ((i=0;i<\${#args[@]};i++)); do
  case "\${args[i]}" in --jq) expr="\${args[i+1]}";; --label) label="\${args[i+1]}";; --head) head="\${args[i+1]}";; esac
done
case "$1 $2" in
  "issue list") f="$d/list-$label.json";;
  "issue view") f="$d/view-$3.json";;
  "issue create") echo "https://github.com/o/r/issues/$((900 + $(grep -c '^issue create' "$d/calls.log")))"; exit 0;;
  "pr list") f="$d/prs-\${head//\\//_}.json";;
  "pr view") f="$d/prview-$3.json";;
  "api repos/"*) f="$d/api-\${2##*/}.json";;
  *) exit 0;;
esac
[ -f "$f" ] || exit 1
if [ -n "$expr" ]; then jq -r "$expr" "$f"; else cat "$f"; fi
`;
// FACTORY_* and E2E_PORT are dropped: inside a factory session (stop hook) they are set and would leak into the script under test.
const inherited: NodeJS.ProcessEnv = { ...process.env };
for (const k of Object.keys(inherited))
  if (k.startsWith("FACTORY_") || k === "E2E_PORT") Reflect.deleteProperty(inherited, k);
export const gitEnv = {
  ...inherited,
  FACTORY_PROJECT: PROJECT,
  FACTORY_CONFIG: resolve("examples/nextjs-supabase/config"),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function setup() {
  const dir = mkdtempSync(join(tmpdir(), "factory-test-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "gh"));
  writeFileSync(join(dir, "bin", "gh"), FAKE_GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  return { dir, root: join(dir, "root"), wt: (n: number) => join(dir, "root-wt", String(n)) };
}
export type Ctx = ReturnType<typeof setup>;

export const fixture = (c: Ctx, name: string, value: unknown) => {
  writeFileSync(join(c.dir, "gh", `${name}.json`), JSON.stringify(value));
};

export function ticket(c: Ctx, n: number, fields: Record<string, string>) {
  mkdirSync(join(c.root, ".factory", "tickets"), { recursive: true });
  writeFileSync(join(c.root, ".factory", "tickets", `${String(n)}.json`), JSON.stringify(fields));
}
export const ticketField = (c: Ctx, n: number, key: string): string =>
  (
    JSON.parse(
      readFileSync(join(c.root, ".factory", "tickets", `${String(n)}.json`), "utf8"),
    ) as Record<string, string>
  )[key] ?? "";

export const calls = (c: Ctx): string[] => {
  const f = join(c.dir, "gh", "calls.log");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
};

/** Runs `body` after sourcing factory.sh. notify is stubbed so nothing reaches Telegram. */
export function sh(c: Ctx, body: string, env: Record<string, string> = {}) {
  mkdirSync(c.root, { recursive: true });
  const file = join(c.dir, "harness.sh");
  writeFileSync(
    file,
    `source "${SCRIPT}"\nnotify(){ echo "$*" >>"${c.dir}/notified"; }\n${body}\n`,
  );
  const r = spawnSync("bash", [file], {
    encoding: "utf8",
    env: {
      ...gitEnv,
      PATH: `${join(c.dir, "bin")}:${process.env.PATH ?? ""}`,
      FACTORY_SOURCE_ONLY: "1",
      FACTORY_ROOT: c.root,
      FAKE_GH_DIR: join(c.dir, "gh"),
      REPO: "o/r",
      ...env,
    },
  });
  return { out: r.stdout, code: r.status };
}

export const brief = (acs: number, questions: string) =>
  `## Goal\nx\n\n## Acceptance criteria\n${Array.from({ length: acs }, (_, i) => `- AC${String(i + 1)}: Given a when b then c`).join("\n")}\n\n## Risk\nRisk: normal\n\n## Open questions\n${questions}\n`;
