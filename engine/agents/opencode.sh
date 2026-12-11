# agent adapter: OpenCode (`opencode run`). Sourced by modules/agent.sh, never run on its own.
# Permissions go in a per-run config file (OPENCODE_CONFIG): everything is denied first, then the factory's allow list
# is opened, then its deny list closed again (in OpenCode the last matching rule wins). Tool names are translated:
# Read/Glob/Grep -> read/glob/grep/list, Edit/Write -> edit, Edit(path) -> edit on path, Bash(cmd *) -> shell "cmd *".
agent_opencode_bin(){ echo opencode; }

# opencode_rules <effect> <factory tool list>: one JSON rule per line
opencode_rules(){
  local eff="$1" IFS=, t a r
  for t in $2; do
    case "$t" in
      Read) a=read; r='*';; Glob) a=glob; r='*';; Grep) a=grep; r='*';;
      Edit|Write) a=edit; r='*';;
      Edit\(*\)|Write\(*\)) a=edit; r="${t#*(}"; r="${r%)}";;
      Bash\(*\)) a=shell; r="${t#Bash(}"; r="${r%)}";;
      WebFetch) a=webfetch; r='*';; WebSearch) a=websearch; r='*';;
      *) continue;;
    esac
    jq -nc --arg a "$a" --arg r "$r" --arg e "$eff" '{action:$a,resource:$r,effect:$e}'
  done
  [ "$eff" = allow ] && [ -n "$2" ] && jq -nc '{action:"list",resource:"*",effect:"allow"}'
  return 0
}

# opencode_config <allowed> <deny>: the per-run config, as JSON
opencode_config(){
  { jq -nc '{action:"*",resource:"*",effect:"deny"}'; opencode_rules allow "$1"; opencode_rules deny "$2"; } \
    | jq -s '{"$schema":"https://opencode.ai/config.json", permissions: .}'
}

# agent_opencode_exec <dir> <sid> <model> <timeout-s> <allowed> <deny> <prompt> <resume> <out>
agent_opencode_exec(){
  local dir="$1" sid="$2" model="$3" tmo="$4" allowed="$5" deny="$6" prompt="$7" resume="$8" out="$9" native rc res=()
  native="$(agent_session_get "$sid")"
  [ -n "$resume" ] && [ -n "$native" ] && res=(--session "$native")
  opencode_config "$allowed" "$deny" >"$out.config.json"
  ( cd "$dir" && OPENCODE_CONFIG="$out.config.json" with_timeout "$tmo" opencode run --format json --model "$model" \
      ${res[@]+"${res[@]}"} "$prompt" </dev/null ) >"$out.raw" 2>"$out.err"
  rc=$?
  python3 "$SCRIPTS/agentout.py" opencode "$out.raw" "$out.err" "$rc" >"$out"
  agent_session_put "$sid" "$(jq -r '.session_id // empty' "$out" 2>/dev/null)"
  return $rc
}

agent_opencode_limit(){
  jq -e '.is_error == true' "$1" >/dev/null 2>&1 || return 1
  cat "$1.raw" "$1.err" 2>/dev/null | grep -qiE 'rate limit|quota|429|too many requests|usage limit|limit (reached|exceeded)'
}

# Auth comes from `opencode auth login` (provider keys in OpenCode's own store): nothing to load here.
agent_opencode_auth(){ :; }

agent_opencode_probe(){
  local o="$STATE/logs/auth-probe-opencode.json" rc
  ( cd "$ROOT" && with_timeout 120 opencode run --format json --model "$1" "Reply with exactly: OK" </dev/null ) >"$o.raw" 2>"$o.err"; rc=$?
  python3 "$SCRIPTS/agentout.py" opencode "$o.raw" "$o.err" "$rc" >"$o"
  jq -e '.is_error == false' "$o" >/dev/null 2>&1 && return 0
  LAST_OUT="$o"; LAST_AGENT=opencode
  if agent_opencode_limit "$o"; then pause_for_limit probe auth; return 1; fi
  log "OpenCode probe failed (rc=$rc): $(head -c 300 "$o.err" | tr '\n' ' ')"
  notify "🔑 Factory: OpenCode did not answer. Run opencode auth login, then factory doctor."
  return 1
}
