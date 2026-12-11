#!/usr/bin/env bash
# checks.sh <worktree> <issue>: deterministic "done" check. Exit 0 = pass. Never trusts the model.
set -uo pipefail
WT="$1"; N="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${FACTORY_ROOT:-$(cd "$HERE/../.." && pwd)}"
STATE="$ROOT/.factory"
PROJ="${FACTORY_PROJECT:-$HERE/project}"; CONF="${FACTORY_CONFIG:-$HERE/config}"
[ -d "$PROJ" ] || PROJ="$HERE/../project"; [ -d "$CONF" ] || CONF="$HERE/../config"
GLOBS="$CONF/high-risk-globs.txt"
. "$HERE/lib.sh"
. "$PROJ/project.env"
cd "$WT" || exit 2
fail=0
say(){ echo "== $*"; }
no(){ echo "FAIL: $*"; fail=1; }

base="$(git merge-base origin/main HEAD)"
changed="$(git diff --name-only "$base"...HEAD)"

say "changes committed"
[ -n "$changed" ] || { echo "FAIL: nothing committed"; exit 1; }
[ -z "$(git status --porcelain)" ] || no "uncommitted changes: commit or discard them"

say "guardrail files untouched"
echo "$changed" | grep -E "$PROJECT_GUARDRAILS_RE" && no "guardrail files are human-only"

say "gates (gates.sh: engine checks, then the project's own)"
REQUIRE_STACK=1 "$HERE/gates.sh" origin/main || fail=1

say "acceptance criteria covered by tests"
acout="$("$HERE/ac-coverage.sh" "$WT" "$N" "$STATE" 2>&1)" || { echo "$acout"; fail=1; }

say "risk tier"
rf=""
risk="$(jq -r '.risk // "normal"' "$STATE/tickets/$N.json" 2>/dev/null)"
rf="$(high_risk_files "$GLOBS" "$changed" | tr '\n' ' ')"; rf="${rf% }"
[ -z "$rf" ] || risk=high
echo "risk=$risk"
jq --arg r "$risk" --arg f "${rf# }" '.risk=$r|.risk_files=$f' "$STATE/tickets/$N.json" >"$STATE/tickets/$N.json.tmp" 2>/dev/null && mv "$STATE/tickets/$N.json.tmp" "$STATE/tickets/$N.json"

[ $fail -eq 0 ] && echo "ALL CHECKS PASSED" || echo "CHECKS FAILED"
exit $fail
