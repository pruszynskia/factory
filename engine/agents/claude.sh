# agent adapter: Claude Code (`claude -p`). Sourced by modules/agent.sh, never run on its own.
# Its JSON output (is_error, result, total_cost_usd, permission_denials) is the factory's normalized form as it is.
agent_claude_bin(){ echo claude; }

# agent_claude_exec <dir> <sid> <model> <timeout-s> <allowed> <deny> <prompt> <resume> <out>
agent_claude_exec(){
  local dir="$1" sid="$2" model="$3" tmo="$4" allowed="$5" deny="$6" prompt="$7" resume="$8" out="$9" sidflag mcp=()
  if [ -n "$resume" ]; then sidflag="--resume"; else sidflag="--session-id"; fi
  [ -n "${MCP_CFG:-}" ] && mcp=(--mcp-config "$MCP_CFG")
  ( cd "$dir" && MCP_TIMEOUT=60000 MCP_TOOL_TIMEOUT=120000 with_timeout "$tmo" claude -p "$prompt" "$sidflag" "$sid" --model "$model" \
      --permission-mode dontAsk --allowedTools "$allowed" --disallowedTools "$deny" ${FACTORY_EFFORT:+--effort "$FACTORY_EFFORT"} \
      --strict-mcp-config ${mcp[@]+"${mcp[@]}"} --output-format json </dev/null ) >"$out" 2>"$out.err"
}

# agent_claude_limit <out>: 0 when the run stopped on a plan usage limit
agent_claude_limit(){
  local o="$1"
  { jq -e '.is_error == true' "$o" >/dev/null 2>&1 || ! jq -e . "$o" >/dev/null 2>&1; } || return 1
  cat "$o" "$o.err" 2>/dev/null | grep -qiE 'usage limit|limit reached|hit your limit|limit will reset|resets? (at|in) |5-hour|weekly limit'
}

agent_claude_auth(){
  unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN   # an API key would bill the API: never use it here
  if [ "${FACTORY_AUTH:-login}" = token ]; then
    if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
      CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s "$PROJECT_NAME-claude-token" -w 2>/dev/null)" || true
    fi
    [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || { log "FACTORY_AUTH=token but no token in Keychain ($PROJECT_NAME-claude-token)"; return 1; }
    export CLAUDE_CODE_OAUTH_TOKEN
  else
    unset CLAUDE_CODE_OAUTH_TOKEN                 # use the normal Claude login (subscription plan)
  fi
}

# agent_claude_probe <model>: one tiny call that catches a rejected login before any issue is touched
agent_claude_probe(){
  local o="$STATE/logs/auth-probe-claude.json"
  ( cd "$ROOT" && with_timeout 90 claude -p "Reply with exactly: OK" --model "$1" --permission-mode dontAsk \
      --allowedTools "Read" --strict-mcp-config --output-format json </dev/null ) >"$o" 2>"$o.err"
  jq -e '.is_error == false' "$o" >/dev/null 2>&1 && return 0
  LAST_OUT="$o"; LAST_AGENT=claude
  if agent_claude_limit "$o"; then pause_for_limit probe auth; return 1; fi
  if grep -qiE 'authenticate|401|invalid' "$o" "$o.err" 2>/dev/null; then
    log "Claude auth rejected"; notify "🔑 Factory: Claude login rejected. Open Claude Code once to sign in again (or re-run claude setup-token and set FACTORY_AUTH=token)."; return 1
  fi
  return 0
}
