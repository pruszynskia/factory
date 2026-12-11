# factory module: state files, locks, auth, docker, preflight. Sourced by factory.sh, never run on its own.
# ---- helpers
log(){ printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$STATE/logs/factory.log" >&2; }
notify(){ python3 "$HERE/notify.py" "$@" >/dev/null 2>&1 || true; }
now(){ date +%s; }
# digest_note <kind> <text> [issue]: something the owner reads once a day (the digest), not a message now
digest_note(){ mkdir -p "$STATE"; jq -nc --arg t "$(now)" --arg k "$1" --arg x "$2" --arg n "${3:-}" '{ts:($t|tonumber),kind:$k,text:$x,issue:$n}' >>"$STATE/digest-events.jsonl"; log "$2"; }
# auto_pause <env|red> <reason>: the PAUSE flag keeps who set it and why. An `env` pause (Docker, Supabase, a broken environment) is healed
# by the tick; a `red` pause (main is red and not reverted) waits for you. A manual pause is an empty file or "manual" and is never cleared by the factory.
auto_pause(){ printf 'auto %s %s %s\n' "$1" "$(now)" "$2" >"$STATE/PAUSE"; log "PAUSE (auto, $1): $2"; }
pause_kind(){ local a k; [ -f "$STATE/PAUSE" ] || return 1; read -r a k _ <"$STATE/PAUSE"; if [ "$a" = auto ]; then echo "$k"; else echo manual; fi; }
pause_reason(){ [ -f "$STATE/PAUSE" ] && cut -d' ' -f4- "$STATE/PAUSE" | head -n 1; }
# a lock is held only by a live factory.sh: a recycled pid belonging to another program is stale
lock_alive(){ local p; p="$(cat "$STATE/lock/pid" 2>/dev/null)"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null && ps -p "$p" -o command= 2>/dev/null | grep -qE "$LOCK_CMD_RE"; }
newid(){ uuidgen | tr '[:upper:]' '[:lower:]'; }
wt_of(){ echo "$WT_BASE/$1"; }
. "$SCRIPTS/lib.sh"   # with_timeout
tf(){ echo "$STATE/tickets/$1.json"; }
tget(){ [ -f "$(tf "$1")" ] && jq -r --arg k "$2" '.[$k] // empty' "$(tf "$1")"; }
tset(){ local f; f="$(tf "$1")"; [ -f "$f" ] || echo '{}' >"$f"; jq --arg k "$2" --arg v "$3" '.[$k]=$v' "$f" >"$f.tmp" && mv "$f.tmp" "$f"; }

acquire_lock(){
  if ! mkdir "$STATE/lock" 2>/dev/null; then
    local p; p="$(cat "$STATE/lock/pid" 2>/dev/null)"
    [ -n "$p" ] || { sleep "${LOCK_WAIT:-1}"; p="$(cat "$STATE/lock/pid" 2>/dev/null)"; }   # the owner may be between mkdir and writing its pid
    if ! lock_alive; then
      # stale: mv is atomic, so only one racer wins the takeover
      mv "$STATE/lock" "$STATE/lock.stale.$$" 2>/dev/null || return 1
      rm -rf "$STATE/lock.stale.$$"
      mkdir "$STATE/lock" 2>/dev/null || return 1
    else
      return 1
    fi
  fi
  echo $$ >"$STATE/lock/pid"
}
release_lock(){ ui_down; rm -rf "$STATE/lock"; }

load_auth(){
  unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN   # an API key would bill the API: never use it here
  if [ "${FACTORY_AUTH:-login}" = token ]; then
    if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
      CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s "$PROJECT_NAME-claude-token" -w 2>/dev/null)" || true
    fi
    [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || { log "FACTORY_AUTH=token but no token in Keychain ($PROJECT_NAME-claude-token)"; return 1; }
    export CLAUDE_CODE_OAUTH_TOKEN
  else
    unset CLAUDE_CODE_OAUTH_TOKEN                 # use the normal Claude login (Pro plan)
  fi
}

auth_probe(){   # one tiny Haiku call: catches a rejected login before any issue is touched
  local o="$STATE/logs/auth-probe.json"
  ( cd "$ROOT" && with_timeout 90 claude -p "Reply with exactly: OK" --model "$MODEL_LIGHT" --permission-mode dontAsk \
      --allowedTools "Read" --strict-mcp-config --output-format json </dev/null ) >"$o" 2>/dev/null
  jq -e '.is_error == false' "$o" >/dev/null 2>&1 && return 0
  LAST_OUT="$o"
  if limit_hit "$o"; then pause_for_limit probe auth; return 1; fi
  if grep -qiE 'authenticate|401|invalid' "$o" 2>/dev/null; then
    log "Claude auth rejected"; notify "🔑 Factory: Claude login rejected. Open Claude Code once to sign in again (or re-run claude setup-token and set FACTORY_AUTH=token)."; return 1
  fi
  return 0
}

ensure_docker(){
  proj_uses_docker || return 0
  if ! docker info >/dev/null 2>&1; then
    log "starting Docker"; open -a Docker 2>/dev/null
    local i; for i in $(seq 1 24); do sleep 5; docker info >/dev/null 2>&1 && break; done
    docker info >/dev/null 2>&1 || { log "Docker did not start"; return 1; }
  fi
  proj_stack_up
}

preflight(){
  local c; for c in gh jq git python3 perl uuidgen claude $PROJECT_TOOLS; do command -v "$c" >/dev/null || { log "missing tool: $c"; return 1; }; done
  proj_tools_ok || return 1
  load_auth || return 1
  quota_gate || return 2   # before the probe: a full window costs no Claude call. 2 = quota pause, not a failure
  auth_probe || return 1
  gh auth status >/dev/null 2>&1 || { log "gh is not logged in"; return 1; }
  proj_ready || return 1
  ensure_docker || return 1
  local l; for l in split audit; do gh label create "$l" -R "$REPO" --force >/dev/null 2>&1; done   # so label edits on umbrellas and audit issues never fail
  proj_warnings   # warn only: e.g. UI tickets still run, just without a working browser
}

