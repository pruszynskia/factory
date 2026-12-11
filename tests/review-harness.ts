import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh, ticket, type Ctx } from "./harness";
import { git, put } from "./gates-harness";

export const N = 7;
/** A well-formed blocking item. */
export const item = (kind: string, i: number) =>
  `[${kind}] src/a.ts:${String(i)}: input ${String(i)} gives the wrong total → compare in cents`;

/** Ticket #7 with a worktree: one commit on top of origin/main holding `files`, and an issue with two ACs. */
export function reviewTicket(
  c: Ctx,
  fields: Record<string, string> = {},
  files: Record<string, string> = { "src/a.ts": "x" },
) {
  const wt = c.wt(N);
  mkdirSync(wt, { recursive: true });
  git(wt, "init", "-q", "-b", "agent/7");
  put(wt, { "base.txt": "base", ".gitignore": ".review.json\n.review-reply.md\n" });
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "base");
  git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
  put(wt, files);
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "work");
  ticket(c, N, { status: "active", risk: "normal", ui: "0", ...fields });
  mkdirSync(join(c.root, ".factory", "issues"), { recursive: true });
  writeFileSync(
    join(c.root, ".factory", "issues", "7.json"),
    JSON.stringify({ body: "## Acceptance criteria\n- AC1: totals add up\n- AC2: nothing leaks" }),
  );
  return wt;
}

/** The verdict the k-th reviewer session writes (nudges are sessions too). No file = the session writes nothing. */
export const verdict = (c: Ctx, k: number, blocking: unknown[], notes: string[] = []) => {
  writeFileSync(join(c.dir, `v${String(k)}.json`), JSON.stringify({ blocking, notes }));
};

// Stubs: reviewer sessions copy the next canned verdict and save their prompt; the fixer commits, saves its prompt,
// and writes the reply file when one is queued. The log tells sessions, browser use and checks apart.
const stubs = (c: Ctx) => `D="${c.dir}"
prep_ticket(){ [ -f "$D/rebase" ] && git -C "$(wt_of "$1")" commit -q --allow-empty -m rebased; return 0; }
stage_checks(){ echo checks >>"$D/log"; return 0; }
limit_hit(){ return 1; }
run_claude(){
  local k; k=$(( $(cat "$D/k" 2>/dev/null || echo 0) + 1 )); echo "$k" >"$D/k"
  printf '%s' "$6" >"$D/prompt-$k"; echo "session sid=$2 model=$3 resume=\${7:-}" >>"$D/log"
  LAST_OUT=/dev/null
  [ -f "$D/v$k.json" ] && cp "$D/v$k.json" "$1/.review.json"
  return 0
}
run_claude_ui(){
  if [ "$2" = implement ]; then
    local f; f=$(( $(cat "$D/f" 2>/dev/null || echo 0) + 1 )); echo "$f" >"$D/f"
    printf '%s' "$8" >"$D/fix-$f"; echo "fix reply-there=$([ -f "$3/.review-reply.md" ] && echo yes || echo no)" >>"$D/log"
    echo "$(tget "$1" fix_base) $(git -C "$3" rev-parse HEAD)" >"$D/fixbase-$f"
    echo "$f" >>"$3/fixed.txt"; git -C "$3" add fixed.txt; git -C "$3" commit -q -m "fix $f"
    [ -f "$D/reply-$f" ] && cp "$D/reply-$f" "$3/.review-reply.md"
    LAST_OUT=/dev/null; return 0
  fi
  echo "browser" >>"$D/log"; run_claude "$3" "$4" "$5" "$6" "$7" "$8"
}
`;

export const run = (
  c: Ctx,
  body = "stage_review 7; echo rc=$?",
  env: Record<string, string> = {},
) => sh(c, `${stubs(c)}\n${body}`, { MODEL_REVIEW: "sonnet", MODEL_REVIEW_HIGH: "opus", ...env });

export const read = (c: Ctx, name: string) =>
  existsSync(join(c.dir, name)) ? readFileSync(join(c.dir, name), "utf8") : "";
export const log = (c: Ctx) => read(c, "log").split("\n").filter(Boolean);
export const count = (c: Ctx, start: string) => log(c).filter((l) => l.startsWith(start)).length;
