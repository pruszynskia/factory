# Project hooks for any stack: install, check and test are commands from project.env; there is no local stack to manage.
# Sourced by factory.sh after project.env, never run on its own. Replace a function body when your project needs more.

proj_path(){ :; }                                  # add your toolchain to PATH here if launchd's bare PATH lacks it
proj_install(){ [ -z "$PROJECT_INSTALL" ] || ( cd "$1" && eval "$PROJECT_INSTALL" ); }
# proj_tools_ok: each command's program is on PATH (doctor says which one is missing, before any agent call)
proj_tools_ok(){
  local c w; for c in "$PROJECT_INSTALL" "$PROJECT_CHECK_CMD" "$PROJECT_TEST_CMD"; do
    [ -n "$c" ] || continue; w="${c%% *}"
    case "$w" in */*) continue;; esac   # a path such as .venv/bin/python exists only after the install
    command -v "$w" >/dev/null 2>&1 || { log "'$w' (from \"$c\" in .factory/project/project.env) is not on PATH"; return 1; }
  done
}
proj_ready(){
  [ -n "$PROJECT_TEST_CMD" ] && return 0
  log "PROJECT_TEST_CMD is empty in .factory/project/project.env: the factory cannot gate a branch without tests"; return 1
}
proj_warnings(){ :; }

# ---- local services: none
proj_uses_docker(){ return 1; }
proj_stack_up(){ :; }
proj_stack_ok(){ :; }
proj_stack_restart(){ :; }
proj_sync(){ DB_ERR=""; DB_KIND=""; return 0; }

# ---- UI tickets: the dev server in the foreground on port $2
proj_dev_server(){ cd "$1" && PORT="$2" exec bash -c "$PROJECT_DEV_CMD"; }

# ---- merge: a migration that drops or truncates data waits for the owner (with HOLD_DESTRUCTIVE_SQL=1)
proj_destructive(){
  [ -n "$PROJECT_MIGRATIONS" ] || return 1
  git -C "$1" diff origin/main...HEAD -- "$PROJECT_MIGRATIONS/" 2>/dev/null | grep -E '^\+[^+]' | grep -vE '^\+[[:space:]]*--' \
    | grep -iqE '(^|[^a-z_])(drop|truncate)([^a-z_]|$)'
}

# ---- drift audit input: the product's feature list
proj_audit_input(){ echo "## $PROJECT_FEATURES"; cat "$ROOT/$PROJECT_FEATURES" 2>/dev/null; }
PROJECT_AUDIT_WORDS="For each feature in $PROJECT_FEATURES"
