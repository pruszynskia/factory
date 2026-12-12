#!/usr/bin/env bash
# slop-lint.sh <merge-base>: free, deterministic check of the lines a change adds (no agent, no tokens).
# Prints "FAIL: ..." for things that are never right in shipped code, "WARN: ..." for things a reviewer should look at.
# Test files and docs are skipped. STANDARDS_GATE=fail (default) | warn (FAIL lines print as WARN) | off.
# Exit 1 when a FAIL line was printed.
mb="${1:?usage: slop-lint.sh <merge-base>}"; mode="${STANDARDS_GATE:-fail}"; bad=0
[ "$mode" = off ] && exit 0
SRC='\.(ts|tsx|js|jsx|mjs|cjs|py)$'; TESTS='(\.test\.|\.spec\.|(^|/)(tests?|__tests__|e2e)/|(^|/)conftest\.py$)'
hit(){ # <level> <label> <regex> <file-regex-or-empty>
  local lvl="$1" label="$2" re="$3" only="${4:-}" f n
  [ "$lvl" = FAIL ] && [ "$mode" = warn ] && lvl=WARN
  for f in $files; do
    [ -z "$only" ] || echo "$f" | grep -qE "$only" || continue
    n="$(git diff -U0 "$mb" HEAD -- "$f" | grep -E '^\+[^+]' | grep -cE "$re")"
    [ "$n" -gt 0 ] && { echo "$lvl: $f adds $n line(s) with $label"; [ "$lvl" = FAIL ] && bad=1; }
  done
  return 0
}
files="$(git diff --name-only --diff-filter=AM "$mb" HEAD | grep -E "$SRC" | grep -vE "$TESTS")"
[ -n "$files" ] || exit 0
hit FAIL "@ts-nocheck, a blanket eslint-disable or a ts-ignore with no reason (fix the cause or say why)" '@ts-nocheck|eslint-disable[[:space:]]*(\*/)?$|@ts-ignore[[:space:]]*$|@ts-expect-error[[:space:]]*$|#[[:space:]]*type:[[:space:]]*ignore[[:space:]]*$' '\.(ts|tsx|js|jsx|mjs|cjs|py)$'
hit FAIL "an empty catch or bare except that hides errors" 'catch[[:space:]]*(\([^)]*\))?[[:space:]]*\{[[:space:]]*\}|except[[:space:]]*:[[:space:]]*(pass)?[[:space:]]*$' ''
hit FAIL "a leftover debugger or merge marker" '^\+[[:space:]]*debugger;?[[:space:]]*$|^\+(<<<<<<<|>>>>>>>) ' ''
hit WARN "console.log or print left in (use the project logger or remove)" 'console\.(log|debug)\(|^\+[[:space:]]*print\(' ''
hit WARN "the any type or an as-any cast" ':[[:space:]]*any\b|as any\b|<any>' '\.(ts|tsx)$'
hit WARN "a TODO or FIXME with no issue number" '(TODO|FIXME)([^#(]|$)' ''
exit $bad
