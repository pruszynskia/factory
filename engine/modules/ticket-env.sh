# factory module: per-ticket environment: env files, project sync, prep. Sourced by factory.sh, never run on its own.
# ---- per-ticket environment: the factory prepares it before every session, the agent never does (its allowlist has no fetch, rebase or server control)
# env_files <wt>: the project's env files ($PROJECT_ENV_FILES) from the main checkout when missing or older. 0 = current, 2 = copied
env_files(){
  local wt="$1" f rc=0
  for f in $PROJECT_ENV_FILES; do
    [ -f "$ROOT/$f" ] || continue
    [ -f "$wt/$f" ] && ! [ "$ROOT/$f" -nt "$wt/$f" ] && continue
    cp -p "$ROOT/$f" "$wt/$f" && rc=2 && log "copied $f into $wt"
  done
  return $rc
}
# prep_ticket <n>: base, env files, database. 0 = nothing changed, 2 = something changed (a blocked session is worth one rerun),
# 1 = rebase conflict (reason set), 3 = database broken (reason set, factory paused: every ticket needs it)
prep_ticket(){
  local n="$1" wt rc changed=0; wt="$(wt_of "$n")"
  [ -d "$wt" ] || return 0
  refresh_base "$n"; rc=$?
  [ $rc -eq 1 ] && return 1
  [ $rc -eq 2 ] && { changed=1; log "#$n rebased onto origin/main"; }
  env_files "$wt" || changed=1
  proj_sync "$wt"; rc=$?   # the project's local services match this worktree (here: the database holds its migrations)
  if [ $rc -eq 1 ]; then
    tset "$n" reason "${DB_ERR:-local database reset failed (see .factory/logs/)}"
    [ "$DB_KIND" != dup ] || return 1   # a duplicate version nobody can rename is this ticket's problem, never a reason to stop the factory
    auto_pause env "#$n: local database reset failed"; return 3
  fi
  [ $rc -eq 2 ] && changed=1
  [ $changed -eq 1 ] && return 2
  return 0
}

