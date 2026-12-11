# Project gates (example Next.js + Supabase app): sourced by the engine's gates.sh after its own checks, never run on its own.
# Uses the engine's helpers and variables: say, no, step <s> <label> <cmd...>, flaky <s> <label> <cmd...>, try, high_risk_files,
# $mb (merge base), $base, $changed (changed files), $ALLOW, $GLOBS, $T_CHECK, $T_TEST, $T_DB, $T_E2E, $T_STACK, $fail.

say "new dependencies are on the allowlist"
if echo "$changed" | grep -q '^package.json$'; then
  newdeps="$(python3 - "$mb" <<'PY'
import json, subprocess, sys
base = sys.argv[1]
def deps(txt):
    d = json.loads(txt) if txt else {}
    return set(d.get("dependencies", {})) | set(d.get("devDependencies", {}))
old = subprocess.run(["git", "show", f"{base}:package.json"], capture_output=True, text=True).stdout
new = open("package.json").read()
print("\n".join(sorted(deps(new) - deps(old))))
PY
)"
  for p in $newdeps; do
    ok=1; while IFS= read -r l; do case "$l" in ''|'#'*) continue;; esac; case "$p" in $l) ok=0; break;; esac; done <"$ALLOW"
    [ $ok -eq 0 ] || no "dependency '$p' is not on the allowlist"
  done
fi

say "migrations are append-only"
if [ -d supabase/migrations ]; then
  versions="$(git ls-tree --name-only "$base" supabase/migrations/ 2>/dev/null | sed -n 's#.*/\([0-9][0-9]*\)_.*\.sql$#\1#p' | sort)"
  newest="$(echo "$versions" | tail -n 1)"
  dups="$(echo "$versions" | uniq -d)"
  # the one allowed change: an unchanged-content rename of a migration whose version is duplicated on main
  moved="$(git diff --name-status -M100% "$mb" HEAD -- supabase/migrations/ | awk -F'\t' '$1=="R100"{print $2}')"
  while IFS=$'\t' read -r st f; do
    [ -n "$st" ] || continue
    if [ "$st" = D ] && echo "$moved" | grep -qxF "$f" && echo "$dups" | grep -qxF "$(basename "$f" | sed -n 's#^\([0-9][0-9]*\)_.*#\1#p')"; then continue; fi
    # a second copy of a migration that main already holds byte-for-byte (two parallel fixes of one clash) may be deleted
    if [ "$st" = D ]; then
      twin="$(git ls-tree --name-only "$base" supabase/migrations/ | grep -vxF "$f" | while read -r o; do cmp -s <(git show "$mb:$f") <(git show "$base:$o") && echo "$o" && break; done)"
      [ -z "$twin" ] || continue
    fi
    if [ "$st" != A ]; then no "existing migration $f was changed or deleted (add a new migration instead)"; continue; fi
    v="$(basename "$f" | sed -n 's#^\([0-9][0-9]*\)_.*\.sql$#\1#p')"
    if [ -z "$v" ]; then no "migration $f has no numeric version prefix"
    elif [ -n "$newest" ] && [ "$v" -le "$newest" ]; then no "new migration $f is not newer than the newest on main ($newest): rename it with a later version"; fi
  done <<<"$(git diff --name-status --no-renames "$mb" HEAD -- supabase/migrations/)"
fi

say "no size rule is switched off"
# An added eslint-disable for a size or complexity rule hides an oversized file or function; split it instead
for f in $(echo "$changed" | grep -E '\.(ts|tsx|mjs)$'); do
  [ -f "$f" ] || continue
  git diff "$mb" HEAD -- "$f" | grep -E '^\+[^+]' | grep -qE 'eslint-disable.*(max-lines|complexity)' \
    && no "$f adds an eslint-disable for a size or complexity rule (max-lines, max-lines-per-function, complexity): split the file or function instead"
done

# static checks need no stack: they run first, so CI starts the stack while they run
say "static checks (pnpm check)"
step "$T_CHECK" "pnpm check" pnpm check

stack=0
if [ -f supabase/config.toml ]; then
  say "local Supabase stack"
  if [ -n "${STACK_READY_FILE:-}" ]; then
    i=0; while [ ! -e "$STACK_READY_FILE" ] && [ $i -lt "$T_STACK" ]; do sleep 1; i=$((i + 1)); done
    [ -e "$STACK_READY_FILE" ] || echo "stack start did not finish within ${T_STACK}s"
  fi
  if try 60 supabase status >/dev/null 2>&1; then stack=1
  elif [ "${REQUIRE_STACK:-}" = 1 ]; then no "local Supabase stack is not running (REQUIRE_STACK=1)"
  else echo "SKIP: local Supabase stack is not running; database gates skipped"; fi
fi
if [ $stack -eq 1 ]; then
  say "database: reset, lint, pgTAP"
  step "$T_DB" "supabase db reset" supabase db reset \
    && step "$T_DB" "supabase db lint" supabase db lint --fail-on error \
    && step "$T_DB" "supabase test db" supabase test db
fi

say "unit tests (pnpm test)"
flaky "$T_TEST" "pnpm test" pnpm test

mode="${GATES_E2E:-changed}"
specs=""
for f in $changed; do case "$f" in tests/e2e/*.spec.ts) [ -f "$f" ] && specs="$specs $f";; esac; done
if [ "$mode" = high ] && [ -z "$(high_risk_files "$GLOBS" "$changed")" ]; then specs=""; fi
[ "$mode" = none ] && specs=""
if [ -n "$specs" ]; then
  say "e2e (changed specs:$specs)"
  if [ $fail -ne 0 ]; then echo "SKIP: e2e, an earlier gate failed"
  elif [ $stack -ne 1 ]; then echo "SKIP: e2e needs the local Supabase stack"
  else
    eval "$(supabase status -o env 2>/dev/null)"
    export NEXT_PUBLIC_SUPABASE_URL="${API_URL:-}" NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="${PUBLISHABLE_KEY:-${ANON_KEY:-}}" \
      SUPABASE_ANON_KEY="${ANON_KEY:-}" SUPABASE_SECRET_KEY="${SECRET_KEY:-${SERVICE_ROLE_KEY:-}}" \
      SUPABASE_SERVICE_ROLE_KEY="${SERVICE_ROLE_KEY:-}" SUPABASE_JWT_SECRET="${JWT_SECRET:-}" POSTGRES_URL="${DB_URL:-}"
    # a port only this run uses: playwright.config.ts reuses any server it finds on E2E_PORT
    E2E_PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"; export E2E_PORT
    [ -z "${CI:-}" ] || step "$T_CHECK" "playwright install" pnpm exec playwright install --with-deps chromium
    # shellcheck disable=SC2086
    flaky "$T_E2E" "e2e" pnpm exec playwright test $specs
  fi
fi

