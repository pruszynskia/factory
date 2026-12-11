# factory module: pauses and self-heal. Sourced by factory.sh, never run on its own.
# ---- pauses (a usage limit, the daily budget, a broken environment)
paused_now(){
  [ -f "$STATE/paused.json" ] || return 1
  local u; u="$(jq -r .until "$STATE/paused.json" 2>/dev/null)"
  [ -n "$u" ] && [ "$(now)" -lt "$u" ] && return 0
  rm -f "$STATE/paused.json"; return 1
}
set_pause(){
  jq -n --arg u "$1" --arg w "$2" '{until:($u|tonumber),why:$w}' >"$STATE/paused.json"
  log "paused until $(date -r "$1" '+%F %T'): $2"
  keep_awake "$1"
}
# notify_once <key> <ttl-seconds> <text...>: sends at most once per ttl for the same key
notify_once(){
  local k="$1" ttl="$2" f; shift 2; f="$STATE/notified/$k"; mkdir -p "$STATE/notified"
  if [ -f "$f" ] && [ $(( $(now) - $(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f") )) -lt "$ttl" ]; then return 0; fi   # GNU stat, else BSD (CI runs the tests on Linux)
  : >"$f"; notify "$@"
}
health_ok(){
  docker info >/dev/null 2>&1 || return 1
  proj_uses_docker || return 0
  proj_stack_ok
}
# heal_env: what a person would do first, no tokens. 0 = Docker and the local stack are healthy afterwards (project/hooks.sh decides what the stack is)
heal_env(){
  local base i p wt gd
  log "heal_env: start"
  if ! docker info >/dev/null 2>&1; then
    open -a Docker 2>/dev/null
    for i in $(seq 1 "$HEAL_DOCKER_TRIES"); do docker info >/dev/null 2>&1 && break; sleep "${HEAL_POLL:-5}"; done
  fi
  if docker info >/dev/null 2>&1 && proj_uses_docker && ! proj_stack_ok; then proj_stack_restart; fi
  # servers a dead run left on the ports the factory uses
  for base in "$UI_PORT" "$DESIGN_PORT" "$E2E_PORT_BASE"; do
    for i in 0 1 2 3 4 5 6 7 8 9; do p=$((base+i)); lsof -ti "tcp:$p" 2>/dev/null | xargs kill 2>/dev/null; done
  done
  git -C "$ROOT" worktree prune 2>/dev/null
  for wt in "$WT_BASE"/*/; do   # a rebase a dead run left half done
    [ -e "$wt/.git" ] || continue
    gd="$(git -C "$wt" rev-parse --git-path rebase-merge 2>/dev/null)"; [ -d "$wt/$gd" ] || [ -d "$gd" ] || { gd="$(git -C "$wt" rev-parse --git-path rebase-apply 2>/dev/null)"; [ -d "$wt/$gd" ] || [ -d "$gd" ] || continue; }
    git -C "$wt" rebase --abort >/dev/null 2>&1 && log "heal_env: aborted a stale rebase in $wt"
  done
  health_ok
}
# heal_tick: the tick's answer to an automatic env pause. 0 = healed and the pause is gone, 1 = still paused (or not due, or not ours to clear).
# Backoff 15 min, 1 h, 4 h; the owner is pinged once, at the third failed heal.
heal_tick(){
  local k att next b
  [ "$(pause_kind)" = env ] || return 1
  att="$(jq -r '.attempts // 0' "$STATE/heal.json" 2>/dev/null || echo 0)"; next="$(jq -r '.next // 0' "$STATE/heal.json" 2>/dev/null || echo 0)"
  [ "$(now)" -ge "$next" ] || return 1
  if heal_env; then
    digest_note healed "healed after $att failed attempt(s): $(pause_reason)"
    rm -f "$STATE/PAUSE" "$STATE/heal.json"; return 0
  fi
  att=$((att+1))
  set -- ${HEAL_BACKOFF:-900 3600 14400}; b="${!att:-$3}"   # the third wait repeats
  jq -n --argjson a "$att" --argjson n "$(( $(now) + b ))" '{attempts:$a,next:$n}' >"$STATE/heal.json"
  log "heal_env failed (attempt $att): next try in $((b/60)) min"
  [ "$att" -ne 3 ] || notify --buttons "$BTN_RED" "🩺 The factory could not heal itself after 3 tries: $(pause_reason). Fix it, then: factory resume"
  return 1
}
# on AC power, a detached caffeinate keeps the Mac awake until the pause ends, so the tick can resume the run
keep_awake(){
  local secs=$(( $1 - $(now) )) pf="$STATE/caffeinate.pid"
  [ -f "$pf" ] && kill "$(cat "$pf")" 2>/dev/null
  [ "$secs" -gt 0 ] || return 0
  pmset -g ps 2>/dev/null | grep -q "AC Power" || return 0
  nohup caffeinate -i -t "$secs" >/dev/null 2>&1 &
  echo $! >"$pf"
}
# quota_gate: 0 = a new session may start. The agent-agnostic daily budget always applies; the Claude plan pacing is an
# add-on (modules/claude-quota.sh) that is on while some role runs on claude. 1 = paused (set_pause was called).
quota_gate(){
  budget_gate || return 1
  claude_quota_on || return 0
  claude_quota_gate
}

# budget_gate: MAX_AGENT_MINUTES_DAY caps the agent time all roles spend in one calendar day (0 = off). Ticket count per
# day is MAX_TICKETS_DAY (cmd_run). Both work the same for every agent, whatever its plan counts.
budget_gate(){
  [ "${MAX_AGENT_MINUTES_DAY:-0}" -gt 0 ] 2>/dev/null || return 0
  local start used; start="$(day_start)"
  used="$(jq -s --argjson s "$start" '[.[]|select(.ts >= $s)|.secs // 0]|add // 0' "$STATE/runs.jsonl" 2>/dev/null)"; [ -n "$used" ] || used=0
  [ "$used" -lt $(( MAX_AGENT_MINUTES_DAY * 60 )) ] && return 0
  set_pause "$(( start + 86400 + 300 ))" "today's agent time of ${MAX_AGENT_MINUTES_DAY} min is used"; return 1
}
# day_start: epoch of today's local midnight
day_start(){ local h m s; read -r h m s <<<"$(date '+%H %M %S')"; echo $(( $(now) - 10#$h*3600 - 10#$m*60 - 10#$s )); }
