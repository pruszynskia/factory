# agent adapter: GitHub Copilot CLI (`copilot -p`). Sourced by modules/agent.sh, never run on its own.
# Tool lists arrive in the factory's form (Claude Code names, e.g. "Read,Edit,Bash(git add *)") and are translated:
# Edit/Write -> write, Edit(path) -> write(path), Bash(cmd *) -> shell(cmd:*), Bash(cmd) -> shell(cmd), WebFetch -> url.
# Reading files in the working directory needs no rule. Claude-only tools (Skill, Agent, Task, TodoWrite, mcp__*) are dropped.
agent_copilot_bin(){ echo copilot; }

# copilot_tools <factory tool list>: the same list in Copilot CLI permission syntax, comma-separated
copilot_tools(){
  local IFS=, t out="" c
  for t in $1; do
    case "$t" in
      Edit|Write) c=write;;
      Edit\(*\)|Write\(*\)) c="write(${t#*(}";;
      Bash\(*\ \*\)) c="${t#Bash(}"; c="shell(${c% \*)}:*)";;
      Bash\(*\*\)) c="${t#Bash(}"; c="shell(${c%\*)}:*)";;
      Bash\(*\)) c="shell(${t#Bash(}";;
      WebFetch|WebSearch) c=url;;
      *) continue;;
    esac
    case ",$out," in *",$c,"*) ;; *) out="${out:+$out,}$c";; esac
  done
  printf '%s' "$out"
}

# agent_copilot_exec <dir> <sid> <model> <timeout-s> <allowed> <deny> <prompt> <resume> <out>
agent_copilot_exec(){
  local dir="$1" sid="$2" model="$3" tmo="$4" allowed="$5" deny="$6" prompt="$7" resume="$8" out="$9" native rc res=()
  native="$(agent_session_get "$sid")"
  [ -n "$resume" ] && [ -n "$native" ] && res=("--resume=$native")
  ( cd "$dir" && with_timeout "$tmo" copilot -p "$prompt" --model "$model" --output-format json \
      --allow-tool "$(copilot_tools "$allowed")" --deny-tool "$(copilot_tools "$deny")" ${res[@]+"${res[@]}"} </dev/null ) >"$out.raw" 2>"$out.err"
  rc=$?
  python3 "$SCRIPTS/agentout.py" copilot "$out.raw" "$out.err" "$rc" >"$out"
  agent_session_put "$sid" "$(jq -r '.session_id // empty' "$out" 2>/dev/null)"
  return $rc
}

# agent_copilot_limit <out>: 0 when the run stopped on a rate limit or the plan's request quota
agent_copilot_limit(){
  jq -e '.is_error == true' "$1" >/dev/null 2>&1 || return 1
  cat "$1.raw" "$1.err" 2>/dev/null | grep -qiE 'rate limit|quota|premium requests|429|too many requests|limit (reached|exceeded)'
}

# Auth comes from `copilot login` or COPILOT_GITHUB_TOKEN / GH_TOKEN in the environment: nothing to load here.
agent_copilot_auth(){ :; }

agent_copilot_probe(){
  local o="$STATE/logs/auth-probe-copilot.json" rc
  ( cd "$ROOT" && with_timeout 120 copilot -p "Reply with exactly: OK" --model "$1" --output-format json </dev/null ) >"$o.raw" 2>"$o.err"; rc=$?
  python3 "$SCRIPTS/agentout.py" copilot "$o.raw" "$o.err" "$rc" >"$o"
  jq -e '.is_error == false' "$o" >/dev/null 2>&1 && return 0
  LAST_OUT="$o"; LAST_AGENT=copilot
  if agent_copilot_limit "$o"; then pause_for_limit probe auth; return 1; fi
  log "Copilot CLI probe failed (rc=$rc): $(head -c 300 "$o.err" | tr '\n' ' ')"
  notify "🔑 Factory: the Copilot CLI did not answer. Run copilot once to sign in, then factory doctor."
  return 1
}
