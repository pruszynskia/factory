# Project hooks: the stack-specific steps the engine calls (example: nvm node + pnpm, Docker, local Supabase stack).
# Sourced by factory.sh after project.env, never run on its own. Another project replaces these function bodies.

# proj_path: launchd gives a bare PATH. Add the newest nvm node (major from .nvmrc) that has pnpm.
proj_path(){
  NODE_MAJOR="$(tr -dc '0-9.' <"$ROOT/.nvmrc" 2>/dev/null | cut -d. -f1)"
  NVM_BIN="$(ls "$HOME"/.nvm/versions/node/v${NODE_MAJOR:-24}.*/bin/pnpm 2>/dev/null | sort -V | tail -1)"; NVM_BIN="${NVM_BIN%/pnpm}"
  [ -n "$NVM_BIN" ] || [ -n "${FACTORY_SOURCE_ONLY:-}" ] || { echo "factory: no nvm node v${NODE_MAJOR:-24} with pnpm; run: nvm install ${NODE_MAJOR:-24} && corepack enable pnpm" >&2; exit 1; }
  export PATH="${NVM_BIN:+$NVM_BIN:}$PATH"
}
# proj_install <dir>: install dependencies in a checkout (output goes where the caller sends it)
proj_install(){ ( cd "$1" && $PROJECT_INSTALL ); }
# proj_tools_ok: the toolchain works (preflight, before any Claude call)
proj_tools_ok(){
  [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" = "${NODE_MAJOR:-24}" ] || { log "node is not v${NODE_MAJOR:-24} (.nvmrc): nvm install ${NODE_MAJOR:-24}"; return 1; }
  (cd "$ROOT" && pnpm -v >/dev/null 2>&1) || { log "pnpm does not run in $ROOT (corepack enable pnpm)"; return 1; }
}
# proj_ready: the repo has the commands the gates run (preflight)
proj_ready(){
  { [ -f "$ROOT/package.json" ] && jq -e '.scripts.check and .scripts.test' "$ROOT/package.json" >/dev/null 2>&1; } && return 0
  log "package.json needs 'check' and 'test' scripts before the factory can gate a branch"; return 1
}
# proj_warnings: things that degrade a run without stopping it (preflight, last)
proj_warnings(){
  ls "$HOME"/Library/Caches/ms-playwright/chromium-* >/dev/null 2>&1 || log "no chromium for Playwright MCP: run 'npx @playwright/mcp@0.0.83 install-browser chromium' once"
}

# ---- local services. proj_uses_docker: 0 = this project needs Docker and a local stack
proj_uses_docker(){ [ -d "$ROOT/supabase" ]; }
proj_stack_up(){ (cd "$ROOT" && supabase status >/dev/null 2>&1) || (cd "$ROOT" && supabase start >>"$STATE/logs/supabase.log" 2>&1) || { log "supabase start failed"; return 1; }; }
proj_stack_ok(){ ( cd "$ROOT" && with_timeout 60 supabase status >/dev/null 2>&1 ); }
proj_stack_restart(){ ( cd "$ROOT" && with_timeout 300 supabase stop >>"$STATE/logs/supabase.log" 2>&1; with_timeout 900 supabase start >>"$STATE/logs/supabase.log" 2>&1 ); }

# ---- the one local database must match the worktree. proj_sync <wt>: 0 = it does, 2 = reset to it, 1 = failed (DB_ERR, DB_KIND=dup when
# only the ticket is affected). Called by prep_ticket before every session.
proj_sync(){ db_sync "$@"; }
# migration versions the shared local stack has applied, one per line
db_applied(){
  local id; id="$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' "$ROOT/supabase/config.toml" 2>/dev/null | head -n 1)"
  docker exec "supabase_db_$id" psql -U postgres -tAc 'select version from supabase_migrations.schema_migrations' 2>/dev/null
}
# db_fix_dup <wt> <version>: two migrations share a version, because main gained one while this branch was built. Rename the branch's own
# (added since origin/main, committed or not) to a version after every existing one. 0 = renamed, 1 = no migration of this branch has it
db_fix_dup(){
  local wt="$1" v="$2" own f max nv name tracked=0
  own="$( { git -C "$wt" diff --name-only --diff-filter=A origin/main HEAD -- supabase/migrations/; git -C "$wt" ls-files --others --exclude-standard -- supabase/migrations/; } | grep "/${v}_" | tail -n 1)"
  [ -n "$own" ] || return 1
  max="$(cd "$wt/supabase/migrations" && printf '%s\n' *.sql | sed -n 's/^\([0-9][0-9]*\)_.*\.sql$/\1/p' | sort | tail -n 1)"
  nv="$(date +%Y%m%d%H%M%S)"; [ "$nv" -gt "$max" ] || nv=$((max+1))
  name="$(basename "$own")"; name="${name#${v}_}"
  git -C "$wt" ls-files --error-unmatch "$own" >/dev/null 2>&1 && tracked=1
  if [ $tracked -eq 1 ]; then git -C "$wt" mv "$own" "supabase/migrations/${nv}_${name}" || return 1
    git -C "$wt" commit -q -m "chore(db): renumber migration $v to $nv (main gained one with the same version)" -- "$own" "supabase/migrations/${nv}_${name}" || return 1
  else mv "$wt/$own" "$wt/supabase/migrations/${nv}_${name}" || return 1; fi
  log "migration $own renamed to ${nv}_${name}: version $v was taken on main"
  digest_note renamed "migration version $v was taken on main: renamed this branch's migration to ${nv}_${name}"
}
# db_sync <wt>: the one local stack must hold exactly this worktree's migrations (committed or not). 0 = it does, 2 = reset to them, 1 = reset failed
db_sync(){
  local wt="$1" want have dup tries=0
  DB_ERR=""; DB_KIND=""
  [ -d "$wt/supabase/migrations" ] || return 0
  while :; do
    want="$(cd "$wt/supabase/migrations" && printf '%s\n' *.sql | sed -n 's/^\([0-9][0-9]*\)_.*\.sql$/\1/p' | sort)"
    dup="$(printf '%s\n' "$want" | uniq -d | head -n 1)"
    [ -n "$dup" ] || break
    tries=$((tries+1))
    if [ $tries -le 3 ] && db_fix_dup "$wt" "$dup"; then continue; fi
    DB_ERR="two migrations share version $dup in $wt/supabase/migrations and none of them is this branch's own: rename one"; DB_KIND=dup; log "$DB_ERR"; return 1
  done
  have="$(db_applied | tr -d ' ' | grep -v '^$' | sort)"
  [ "$want" = "$have" ] && return 0
  log "local database does not match $wt migrations: supabase db reset"
  ensure_docker && (cd "$wt" && supabase db reset >>"$STATE/logs/supabase.log" 2>&1) && return 2
  return 1
}

# ---- UI tickets. proj_dev_server <wt> <port>: run the app's dev server in the foreground (the engine backgrounds it and logs it)
proj_dev_server(){
  local wt="$1" port="$2" e
  e="$(cd "$ROOT" && supabase status -o env 2>/dev/null)" || e=""
  eval "$e"; cd "$wt" && exec env NEXT_PUBLIC_SUPABASE_URL="${API_URL:-}" NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="${PUBLISHABLE_KEY:-${ANON_KEY:-}}" \
    SUPABASE_ANON_KEY="${ANON_KEY:-}" SUPABASE_SECRET_KEY="${SECRET_KEY:-${SERVICE_ROLE_KEY:-}}" SUPABASE_SERVICE_ROLE_KEY="${SERVICE_ROLE_KEY:-}" \
    SUPABASE_JWT_SECRET="${JWT_SECRET:-}" POSTGRES_URL="${DB_URL:-}" APP_URL="http://localhost:$port" \
    pnpm dev --port "$port"
}

# ---- merge and release. proj_destructive <wt>: 0 = the branch's migrations destroy data or switch row level security off (comments do not count)
proj_destructive(){
  git -C "$1" diff origin/main...HEAD -- "$PROJECT_MIGRATIONS/" 2>/dev/null | grep -E '^\+[^+]' | grep -vE '^\+[[:space:]]*--' \
    | grep -iqE '(^|[^a-z_])(drop|truncate)([^a-z_]|$)|disable +row +level +security'
}

# ---- drift audit input: the product's feature list and screen index (markdown, printed to stdout)
proj_audit_input(){
  echo "## $PROJECT_FEATURES, v1 section"
  awk '/^## /{f=($0 ~ /^## v1 /)} f' "$ROOT/$PROJECT_FEATURES" 2>/dev/null
  echo; echo "## $PROJECT_DESIGN_INDEX"; cat "$ROOT/$PROJECT_DESIGN_INDEX" 2>/dev/null
}
PROJECT_AUDIT_WORDS="For each v1 feature in the FEATURES.md section and each screen group in docs/design/INDEX.md"
