#!/usr/bin/env bash
# ac-coverage.sh <worktree> <issue> [state-dir]: every AC id in the issue must appear in a test title in a test file this branch changed,
# and a UI ticket (or a brief whose test plan names the browser tool) must add or change a browser spec (project/ac.sh).
# Prints "FAIL: ..." per gap. Exit 0 = covered (or no issue file), 1 = gaps.
# Used by checks.sh and the Stop hook. Defaults come from FACTORY_ISSUE and FACTORY_STATE (set by the factory for its sessions).
WT="${1:-.}"; N="${2:-${FACTORY_ISSUE:-}}"; STATE="${3:-${FACTORY_STATE:-}}"
[ -n "$N" ] && [ -n "$STATE" ] && [ -f "$STATE/issues/$N.json" ] || exit 0
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"
cd "$WT" || exit 0
git rev-parse origin/main >/dev/null 2>&1 || exit 0
base="$(git merge-base origin/main HEAD 2>/dev/null)" || exit 0
changed="$(git diff --name-only "$base"...HEAD)"
tfiles="$(ac_test_candidates "$changed")"   # tests this branch touched, not the whole repo
body="$(jq -r .body "$STATE/issues/$N.json")"
rc=0
# ids come from the "Acceptance criteria" section only (leading id of each line), so notes like "parent AC10" elsewhere are not demanded; no such heading = whole body
if echo "$body" | grep -qiE '^## .*acceptance criteria'; then
  ids="$(echo "$body" | awk '/^## /{f=(tolower($0) ~ /acceptance criteria/);next} f' | sed -nE 's/^[[:space:]]*([-*][[:space:]]+)?(\*\*)?(AC[0-9]+).*/\3/p' | sort -u)"
else
  ids="$(echo "$body" | grep -oE '\bAC[0-9]+\b' | sort -u)"
fi
for id in $ids; do
  [ -n "$(ac_test_files "$id" "$tfiles")" ] || { echo "FAIL: no test title in a test file changed in this branch mentions $id"; rc=1; }
done
# a ticket that changes what the user sees needs a browser test
ui="$(jq -r '.ui // empty' "$STATE/tickets/$N.json" 2>/dev/null)"
if [ "$ui" = 1 ] || echo "$body" | awk '/^## /{f=(tolower($0) ~ /test plan/);next} f' | grep -viF "$PROJECT_TEST_PLAN_HEADER" | grep -qi "$PROJECT_E2E_NAME"; then
  echo "$changed" | grep -qE "$PROJECT_E2E_FILES_RE" || { echo "FAIL: this ticket needs a $PROJECT_E2E_NAME spec (it changes the UI, or its test plan names $PROJECT_E2E_NAME): add or change one in $PROJECT_E2E_DIR"; rc=1; }
fi
exit $rc
