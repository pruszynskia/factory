#!/usr/bin/env bash
# gates.sh <base-ref>: the gates every change passes, run in the current checkout. The one definition behind
# checks.sh (factory), CI and verify_main. Prints "== step" headers and "FAIL: ..." lines; exit 0 = all passed.
# The engine runs the checks every project gets (secrets, switched-off tests); project/gates.sh adds the project's own.
#   REQUIRE_STACK=1                 a missing local stack (here: Supabase) fails the run instead of skipping the database gates
#   GATES_E2E=changed|high|none     changed e2e specs always run (default), only when a high-risk path changed, or never
#   GATES_T_CHECK/TEST/DB/E2E       per-step timeouts in seconds (900/1200/600/1500)
#   STACK_READY_FILE=<path>         the stack is still starting (CI starts it in the background): wait for this file, up to GATES_T_STACK (300) s
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"
PROJ="${FACTORY_PROJECT:-$HERE/project}"; CONF="${FACTORY_CONFIG:-$HERE/config}"
[ -d "$PROJ" ] || PROJ="$HERE/../project"; [ -d "$CONF" ] || CONF="$HERE/../config"
. "$PROJ/project.env"
ALLOW="$CONF/allowed-packages.txt"
GLOBS="$CONF/high-risk-globs.txt"
T_CHECK="${GATES_T_CHECK:-900}"; T_TEST="${GATES_T_TEST:-1200}"; T_DB="${GATES_T_DB:-600}"; T_E2E="${GATES_T_E2E:-1500}"; T_STACK="${GATES_T_STACK:-300}"
base="${1:?usage: gates.sh <base-ref>}"
fail=0
say(){ echo "== $*"; }
no(){ echo "FAIL: $*"; fail=1; }
try(){ local t="$1"; shift; with_timeout "$t" "$@"; }
# step <seconds> <label> <command...>
step(){
  local t="$1" l="$2" rc; shift 2
  try "$t" "$@"; rc=$?
  [ $rc -eq 0 ] && return 0
  if [ $rc -eq 142 ]; then no "$l timed out after ${t}s"; else no "$l"; fi
  return 1
}
# flaky <seconds> <label> <command...>: one rerun separates load-induced failures from real ones; a pass on rerun is reported as FLAKY, never hidden
flaky(){
  local t="$1" l="$2"; shift 2
  try "$t" "$@" && return 0
  say "$l failed: rerunning once"
  if try "$t" "$@"; then echo "FLAKY: $l failed once, passed on rerun"; else no "$l"; fi
}

# a base that does not exist (a one-commit repo, a forced push) means: everything is new
git rev-parse -q --verify "$base^{commit}" >/dev/null 2>&1 || base="$(git hash-object -t tree /dev/null)"
mb="$(git merge-base "$base" HEAD 2>/dev/null)" || mb="$base"
changed="$(git diff --name-only "$mb" HEAD)"

say "no secrets in diff"
# written in pieces so this file never matches its own patterns when it changes
SECRET_RE="sk_""live_|sk_test_[A-Za-z0-9]{10,}|eyJhbGc""iOi|-----BEGIN [A-Z ]*PRIVATE KEY|AKIA[0-9A-Z]{16}${PROJECT_SECRET_RE:+|$PROJECT_SECRET_RE}"
git diff "$mb" HEAD | grep -E '^\+' | grep -qE "($SECRET_RE)" \
  && no "secret-like string in diff (the matching line is not printed; search the diff for the patterns in gates.sh)"

say "no test is switched off"
# an added line that hides or narrows a test (the project names the files and the patterns: PROJECT_TEST_FILES_RE, PROJECT_TEST_OFF_RE)
for f in $(echo "$changed" | grep -E "$PROJECT_TEST_FILES_RE"); do
  [ -f "$f" ] || continue
  git diff "$mb" HEAD -- "$f" | grep -E '^\+[^+]' | grep -qE "$PROJECT_TEST_OFF_RE" \
    && no "$f switches a test off or focuses one ($PROJECT_TEST_OFF_WORDS): fix the test instead"
done

say "no slop patterns in added lines"
# free and deterministic (engine/standards/slop-lint.sh): blanket lint/type switch-offs, swallowed errors, leftover debugger; warnings for console.log, any, bare TODO
[ "${STANDARDS:-1}" = 0 ] || "$HERE/standards/slop-lint.sh" "$mb" || no "slop pattern in added lines (see the FAIL lines above); set STANDARDS_GATE=warn to only warn"

# the project's own gates: dependencies, schema, static checks, database, tests, e2e
. "$PROJ/gates.sh"

[ $fail -eq 0 ] && echo "GATES PASSED" || echo "GATES FAILED"
exit $fail
