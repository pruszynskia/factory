# factory module: UI tickets: app and design servers, Playwright MCP. Sourced by factory.sh, never run on its own.
# ---- UI tickets: app dev server + design file server + Playwright MCP, for implement, fix and review
UI_PID=""; DES_PID=""; UI_APP_PORT=""; UI_DES_PORT=""
free_port(){ local p="$1" i; for i in 0 1 2 3 4 5 6 7 8 9; do lsof -ti "tcp:$((p+i))" >/dev/null 2>&1 || { echo $((p+i)); return 0; }; done; return 1; }
design_screens(){ awk '/^## /{f=($0 ~ /^## Design/);next} f' | grep -v '^[[:space:]]*$' | grep -viE '^[-*]? *`?\(?(none|n/a|-)`?[.)]?$'; }
# ui_up <ticket> <worktree>: sets UI_APP_PORT, UI_DES_PORT and MCP_CFG
ui_up(){
  local n="$1" wt="$2" i
  UI_APP_PORT="$(free_port "$UI_PORT")" && UI_DES_PORT="$(free_port "$DESIGN_PORT")" || { log "no free port from $UI_PORT/$DESIGN_PORT, no browser for this run"; return 1; }
  ( proj_dev_server "$wt" "$UI_APP_PORT" >"$STATE/logs/ui-dev.log" 2>&1 ) & UI_PID=$!
  if [ -n "$PROJECT_DESIGN_DIR" ] && [ -d "$wt/$PROJECT_DESIGN_DIR" ]; then
    python3 -m http.server "$UI_DES_PORT" --bind 127.0.0.1 -d "$wt/$PROJECT_DESIGN_DIR" >"$STATE/logs/ui-design.log" 2>&1 & DES_PID=$!
  else
    log "no ${PROJECT_DESIGN_DIR:-design folder} in the worktree: design pages unavailable"
  fi
  for i in $(seq 1 45); do sleep 2; curl -s -o /dev/null "http://localhost:$UI_APP_PORT" && break; done
  curl -s -o /dev/null "http://localhost:$UI_APP_PORT" || { log "dev server did not come up on $UI_APP_PORT (see ui-dev.log)"; ui_down; return 1; }
  jq --arg o "http://localhost:$UI_APP_PORT;http://localhost:$UI_DES_PORT;https://fonts.googleapis.com;https://fonts.gstatic.com" \
    '.mcpServers.playwright.args |= map(if .=="http://localhost:3100" then $o elif .=="1280x720" then "1440x1000" else . end)' "$MCP_PW" >"$STATE/mcp-$n.json" || { ui_down; return 1; }
  MCP_CFG="$STATE/mcp-$n.json"
  log "browser up: app :$UI_APP_PORT design :$UI_DES_PORT"
}
ui_down(){
  [ -n "$UI_PID$DES_PID" ] || return 0
  [ -n "$UI_PID" ] && kill "$UI_PID" 2>/dev/null; [ -n "$DES_PID" ] && kill "$DES_PID" 2>/dev/null
  [ -n "$UI_APP_PORT" ] && lsof -ti "tcp:$UI_APP_PORT" 2>/dev/null | xargs kill 2>/dev/null
  pkill -f 'ms-playwright.*--headless' 2>/dev/null; UI_PID=""; DES_PID=""; MCP_CFG=""; return 0
}
ui_suffix(){   # <ticket> <role: implement|review>
  local n="$1" role="$2" screens
  screens="$(jq -r .body "$STATE/issues/$n.json" 2>/dev/null | design_screens | tr '\n' ' ' | sed 's/ *$//')"
  printf '%s' "This is a UI ticket. The app runs at http://localhost:$UI_APP_PORT ($PROJECT_UI_LOGIN). The design screens are served at http://localhost:$UI_DES_PORT/<file> (files in $PROJECT_DESIGN_DIR, index in $PROJECT_DESIGN_INDEX). Playwright MCP is available. Design screens for this ticket: ${screens:-none listed; match by route in $PROJECT_DESIGN_INDEX}. For each one: read its HTML source, open the design page and your page, take a screenshot of each with browser_take_screenshot (filename like design-NN.png and app-NN.png), then Read both PNGs from .playwright-mcp/. Also check browser_console_messages and browser_network_requests."
  [ "$role" = implement ] && printf '%s' " Required: you may not commit until .playwright-mcp/ holds at least one app-NN.png and one design-NN.png from this session and you have looked at both; the factory logs a warning when it finds none."
  printf '%s' " Follow 'Browser verification' in docs/CODING_STANDARDS.md."
  [ "$role" = review ] && printf '%s' " Reviewer: a mismatch with the design in copy, structure, tokens or 44px targets is a blocking [ac] item; name the screenshot file in its failing scenario. The browser is the one exception to the no-commands rule."
}
# run_agent_ui <ticket> <role> <dir> <sid> <model> <timeout-s> <allowed> <prompt> [resume]: browser only when the ticket is flagged ui=1.
# Every session gets E2E_PORT (playwright.config.ts): the ticket's own UI server, or a free port for Playwright's webServer.
run_agent_ui(){
  local n="$1" role="$2" dir="$3" sid="$4" model="$5" tmo="$6" allowed="$7" prompt="$8" resume="${9:-}" rc shots
  export FACTORY_ISSUE="$n" FACTORY_STATE="$STATE"   # the Stop hook runs the AC-coverage check with these
  if [ "$(tget "$n" ui)" = 1 ] && ui_up "$n" "$dir"; then
    rm -rf "$dir/.playwright-mcp"
    AGENT_ROLE="${AGENT_ROLE:-$role}" E2E_PORT="$UI_APP_PORT" run_agent "$dir" "$sid" "$model" "$tmo" "$allowed,$PW_TOOLS" "$prompt${NL}$(ui_suffix "$n" "$role")" "$resume"; rc=$?
    mkdir -p "$STATE/shots/$n"; cp -R "$dir/.playwright-mcp/." "$STATE/shots/$n/" 2>/dev/null
    shots="$(find "$dir/.playwright-mcp" -name '*.png' 2>/dev/null | wc -l | tr -d ' ')"
    log "#$n $role: browser: $shots screenshots in .factory/shots/$n"
    [ "$shots" -gt 0 ] || { log "#$n $role: UI ticket but no screenshots taken"; tset "$n" ui_warn "no screenshots in $role"; }
    ui_down
  else
    # Playwright starts this worktree's own server on a port nothing else holds, never another checkout's on 3100
    local p; p="$(free_port "$E2E_PORT_BASE")" || p=""
    AGENT_ROLE="${AGENT_ROLE:-$role}" E2E_PORT="$p" run_agent "$dir" "$sid" "$model" "$tmo" "$allowed" "$prompt" "$resume"; rc=$?
    [ -z "$p" ] || lsof -ti "tcp:$p" 2>/dev/null | xargs kill 2>/dev/null
  fi
  return $rc
}

