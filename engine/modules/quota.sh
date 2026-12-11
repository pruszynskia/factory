# factory module: quota handling, self-heal, run_claude. Sourced by factory.sh, never run on its own.
# ---- quota handling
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
  [ "$att" -ne 3 ] || notify "🩺 The factory could not heal itself after 3 tries: $(pause_reason). Fix it, then: factory resume"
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
quota_gate(){
  local out rc
  out="$(python3 "$HERE/quota.py" check --cap5 "$CAP_5H" --cap7 "$CAP_7D" --day-budget "$DAY_BUDGET_7D" --state "$STATE" 2>>"$STATE/logs/quota.log")"; rc=$?
  case $rc in
    10) set_pause "$out" "5-hour window above ${CAP_5H}%"; return 1;;
    11) set_pause "$out" "weekly limit above ${CAP_7D}%"; return 1;;
    12) set_pause "$out" "today's budget of ${DAY_BUDGET_7D} points of the weekly limit is used"; return 1;;
  esac
  return 0
}
limit_hit(){
  local o="$1"
  { jq -e '.is_error == true' "$o" >/dev/null 2>&1 || ! jq -e . "$o" >/dev/null 2>&1; } || return 1
  cat "$o" "$o.err" 2>/dev/null | grep -qiE 'usage limit|limit reached|hit your limit|limit will reset|resets? (at|in) |5-hour|weekly limit'
}
pause_for_limit(){
  local until; until="$(cat "$LAST_OUT" "$LAST_OUT.err" 2>/dev/null | python3 "$HERE/quota.py" parse-limit)"
  set_pause "$until" "limit reached during #$1 ($2)"
}
record_run(){
  local cost; cost="$(jq -r '.total_cost_usd // 0' "$LAST_OUT" 2>/dev/null)"; [ -n "$cost" ] || cost=0
  local denied; denied="$(jq -c '[.permission_denials[]?|.tool_name+((.tool_input.command // "")|if .=="" then "" else " "+.[0:80] end)]|unique' "$LAST_OUT" 2>/dev/null)"; [ -n "$denied" ] || denied='[]'
  jq -nc --arg t "$(now)" --arg n "$1" --arg s "$2" --arg c "$cost" --argjson d "$denied" '{ts:($t|tonumber),ticket:$n,stage:$s,est_cost_usd:($c|tonumber),denied:$d}' >>"$STATE/runs.jsonl"
}

# run_claude <dir> <session-id> <model> <timeout-s> <allowed> <prompt> [resume]
run_claude(){
  local dir="$1" sid="$2" model="$3" tmo="$4" allowed="$5" prompt="$6" resume="${7:-}" out sidflag
  out="$STATE/logs/claude-$(date +%s)-$$-$RANDOM.json"
  if [ -n "$resume" ]; then sidflag="--resume"; else sidflag="--session-id"; fi
  local deny="$DENY" mcp=()
  [ -n "${MCP_CFG:-}" ] && { deny="$DENY_UI"; mcp=(--mcp-config "$MCP_CFG"); }
  ( cd "$dir" && MCP_TIMEOUT=60000 MCP_TOOL_TIMEOUT=120000 with_timeout "$tmo" claude -p "$prompt" "$sidflag" "$sid" --model "$model" \
      --permission-mode dontAsk --allowedTools "$allowed" --disallowedTools "$deny" ${FACTORY_EFFORT:+--effort "$FACTORY_EFFORT"} \
      --strict-mcp-config ${mcp[@]+"${mcp[@]}"} --output-format json </dev/null ) >"$out" 2>"$out.err"
  local rc=$?
  LAST_OUT="$out"
  return $rc
}

