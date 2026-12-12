# factory module: the agent runner. Every role (refine, implement, fix, review, rereview, pr, audit, rescue) starts its
# session through run_agent, which picks the agent for the role and hands the run to that agent's adapter (agents/*.sh).
# Sourced by factory.sh, never run on its own.
#
# Choosing agents (factory.env):
#   FACTORY_AGENT=claude          the default agent for every role: claude | copilot | opencode
#   AGENT_REVIEW=copilot          per role: AGENT_REFINE, AGENT_IMPLEMENT, AGENT_FIX, AGENT_REVIEW, AGENT_REREVIEW,
#                                 AGENT_PR, AGENT_AUDIT, AGENT_RESCUE, AGENT_CHAT (free text from Slack/Telegram), AGENT_STANDARDS, AGENT_PLAN
#   COPILOT_MODEL_sonnet=gpt-5    the model an agent uses where the factory asks for "sonnet" (MODEL_* names a Claude
#   COPILOT_MODEL=gpt-5           model); <AGENT>_MODEL is that agent's model for everything else. Unset: passed as is.
#
# An adapter defines agent_<name>_bin, _exec, _limit, _auth and _probe. _exec leaves the normalized JSON in its <out>
# file: {is_error, result, total_cost_usd, permission_denials} (the shape claude -p prints), so the stages read every
# agent the same way.
FACTORY_ROLES="refine implement fix review rereview pr audit rescue chat standards plan"
for _a in "$SCRIPTS"/agents/*.sh; do . "$_a"; done; unset _a

# agent_for <role>: the agent that runs the role
agent_for(){
  local v; v="AGENT_$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"
  printf '%s' "${!v:-${FACTORY_AGENT:-claude}}"
}
# agents_in_use: every agent some role runs, one per line
agents_in_use(){ local r; for r in $FACTORY_ROLES; do agent_for "$r"; echo; done | sort -u; }
uses_agent(){ agents_in_use | grep -qx "$1"; }
# agent_model <agent> <model>: the model name that agent understands
agent_model(){
  [ "$1" = claude ] && { printf '%s' "$2"; return; }
  local u v; u="$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"
  case "$2" in *[!A-Za-z0-9_]*) printf '%s' "$2"; return;;   # a full model id (gpt-5.1, provider/model) is used as given
    *) v="${u}_MODEL_$2"; [ -n "${!v:-}" ] && { printf '%s' "${!v}"; return; };; esac
  v="${u}_MODEL"; printf '%s' "${!v:-$2}"
}
agent_known(){ declare -F "agent_$1_exec" >/dev/null; }

# sessions: the factory names a session with its own uuid; an agent that picks its own id gets a map entry
agent_session_get(){ cat "$STATE/sessions/$1" 2>/dev/null; }
agent_session_put(){ [ -n "$2" ] || return 0; mkdir -p "$STATE/sessions"; printf '%s' "$2" >"$STATE/sessions/$1"; }

# run_agent <dir> <session-id> <model> <timeout-s> <allowed> <prompt> [resume]; the role comes from AGENT_ROLE (default implement).
# Sets LAST_OUT (normalized JSON), LAST_AGENT and LAST_SECS. Returns the agent's exit code (142 = timed out).
run_agent(){
  local dir="$1" sid="$2" model="$3" tmo="$4" allowed="$5" prompt="$6" resume="${7:-}" role="${AGENT_ROLE:-implement}" agent out deny="${RUN_DENY:-$DENY}" t0 rc
  agent="$(agent_for "$role")"
  agent_known "$agent" || { log "unknown agent '$agent' for role $role (FACTORY_AGENT / AGENT_*)"; LAST_AGENT="$agent"; LAST_OUT=/dev/null; LAST_SECS=0; return 2; }
  [ -n "${MCP_CFG:-}" ] && deny="$DENY_UI"
  if [ -n "${MCP_CFG:-}" ] && [ "$agent" != claude ]; then log "$role runs on $agent: the browser (Playwright MCP) is only wired for claude, so this session has none"; fi
  out="$STATE/logs/$agent-$(date +%s)-$$-$RANDOM.json"
  t0="$(now)"
  "agent_${agent}_exec" "$dir" "$sid" "$(agent_model "$agent" "$model")" "$tmo" "$allowed" "$deny" "$prompt" "$resume" "$out"; rc=$?
  LAST_OUT="$out"; LAST_AGENT="$agent"; LAST_SECS=$(( $(now) - t0 ))
  return $rc
}

# limit_hit <out>: 0 when the last run stopped on its agent's usage or rate limit
limit_hit(){
  local a="${LAST_AGENT:-claude}"
  declare -F "agent_${a}_limit" >/dev/null || return 1
  "agent_${a}_limit" "$1"
}
pause_for_limit(){
  local until; until="$(cat "$LAST_OUT" "$LAST_OUT.raw" "$LAST_OUT.err" 2>/dev/null | python3 "$SCRIPTS/quota.py" parse-limit)"
  set_pause "$until" "${LAST_AGENT:-claude} limit reached during #$1 ($2)"
}
record_run(){
  local cost denied
  cost="$(jq -r '.total_cost_usd // 0' "$LAST_OUT" 2>/dev/null)"; [ -n "$cost" ] || cost=0
  denied="$(jq -c '[.permission_denials[]?|.tool_name+((.tool_input.command // "")|if .=="" then "" else " "+.[0:80] end)]|unique' "$LAST_OUT" 2>/dev/null)"; [ -n "$denied" ] || denied='[]'
  jq -nc --arg t "$(now)" --arg n "$1" --arg s "$2" --arg c "$cost" --argjson d "$denied" --arg a "${LAST_AGENT:-claude}" --arg secs "${LAST_SECS:-0}" \
    '{ts:($t|tonumber),ticket:$n,stage:$s,agent:$a,secs:($secs|tonumber),est_cost_usd:($c|tonumber),denied:$d}' >>"$STATE/runs.jsonl"
}

# agents_ready: tools, login and one tiny probe call for every agent in use (preflight). 1 = not ready.
agents_ready(){
  local a b
  for a in $(agents_in_use); do
    agent_known "$a" || { log "unknown agent '$a' (FACTORY_AGENT / AGENT_*): use claude, copilot or opencode"; return 1; }
    b="$("agent_${a}_bin")"; command -v "$b" >/dev/null || { log "missing tool: $b (agent $a)"; return 1; }
    "agent_${a}_auth" || return 1
  done
}
agents_probe(){
  local a; for a in $(agents_in_use); do "agent_${a}_probe" "$(agent_model "$a" "$MODEL_LIGHT")" || return 1; done
}
