import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brief, calls, fixture, sh, type Ctx } from "./harness";

export const questions = (extra = "") =>
  `- Which currency?${extra}\n  Proposal: EUR\n- Show names?\n  Proposal: no, hidden\n`;
export const withQuestions = (q: string, acs = 2) =>
  brief(acs, q).replace("Risk: normal", "Risk: normal\n\n## Out\nnone");

/**
 * refine_one with a scripted Refiner. Session k (k = 1 first, 2 = the resumed one) writes briefs/7.md from $D/brief-k and
 * answers with $D/res-k; a split file is written when $D/split exists. The call log tells fresh and resumed sessions apart.
 */
const refiner = (c: Ctx) => `D="${c.dir}"
newid(){ echo sid; }; record_run(){ :; }; limit_hit(){ return 1; }
run_claude(){
  local k; k=$(( $(cat "$D/k" 2>/dev/null || echo 0) + 1 )); echo "$k" >"$D/k"
  echo "session $k resume=\${7:-} prompt=$6" >>"$D/log"
  mkdir -p "$STATE/briefs"
  [ -f "$D/brief-$k" ] && cp "$D/brief-$k" "$STATE/briefs/7.md"
  [ "$k" = 1 ] && [ -f "$D/split" ] && cp "$D/split" "$STATE/briefs/7.split.md"
  LAST_OUT="$STATE/o.json"; printf '{"result":"%s"}' "$(cat "$D/res-$k")" >"$LAST_OUT"
}
`;
export const script = (c: Ctx, files: Record<string, string>) => {
  for (const [k, v] of Object.entries(files)) writeFileSync(join(c.dir, k), v);
};
export const refine = (c: Ctx, env: Record<string, string> = {}) =>
  sh(c, `${refiner(c)}\nrefine_one 7; echo rc=$?`, { AUTO_APPROVE: "0", ...env });
export const sessions = (c: Ctx) =>
  readFileSync(join(c.dir, "log"), "utf8")
    .split("\n")
    .filter((l) => l.startsWith("session"));
export const issue = (c: Ctx, labels: string[] = []) => {
  fixture(c, "view-7", {
    body: "## Goal\nx",
    title: "T",
    labels: labels.map((name) => ({ name })),
  });
  fixture(c, "list-", []);
};
export const edits = (c: Ctx) =>
  calls(c)
    .filter((l) => l.startsWith("issue edit 7"))
    .join("\n");
