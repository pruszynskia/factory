# factory module: commands: tick, status, queue, approve and friends. Sourced by factory.sh, never run on its own.
cmd_tick(){
  digest_due && send_digest
  standards_tick || true
  if [ -d "$STATE/lock" ] && lock_alive; then return 0; fi
  if [ -f "$STATE/PAUSE" ]; then heal_tick || return 0; fi
  paused_now && return 0
  local f act=0
  for f in "$STATE"/tickets/[0-9]*.json; do [ -f "$f" ] && [ "$(tget "$(basename "$f" .json)" status)" = active ] && act=1; done
  if [ -n "$AUTO_START_HOUR" ] && [ "$(date +%H)" -ge "$AUTO_START_HOUR" ] && [ "$(cat "$STATE/auto-start.date" 2>/dev/null)" != "$(date +%F)" ]; then
    date +%F >"$STATE/auto-start.date"   # once a day, and only here: no chat message, the digest tells what happened
    log "AUTO_START_HOUR: starting the day's run"
    cmd_run; return 0
  fi
  { [ -f "$STATE/run.json" ] || [ "$act" = 1 ] || red_pr_any; } || return 0   # a waiting PR gone red also starts a run (rescue_red_prs)
  cmd_run --resume-run
}

# 0 = a run can start now; 1 = one is already running (nothing saved); 2 = paused: the run is saved and starts when the pause ends
cmd_canrun(){
  if [ -d "$STATE/lock" ] && lock_alive; then echo "Not started: a run is already in progress (/status)."; return 1; fi
  if [ -f "$STATE/PAUSE" ]; then echo "Not started yet: the PAUSE flag is on. The run is saved and starts within 15 minutes of /resume."; return 2; fi
  if paused_now; then echo "Not started yet: quota pause until $(date -r "$(jq -r .until "$STATE/paused.json")" '+%a %H:%M') ($(jq -r .why "$STATE/paused.json")). The run is saved and starts on its own after that."; return 2; fi
  return 0
}
cmd_resume(){
  rm -f "$STATE/PAUSE" "$STATE/STOP" "$STATE/heal.json"
  if [ -f "$STATE/run.json" ]; then echo "resumed: the saved run restarts within 15 minutes"; else echo "resumed"; fi
}
cmd_status(){
  local f n st all=0 hidden=0 reason closed pr
  [ "${1:-}" = "--all" ] && all=1
  [ -d "$STATE/lock" ] || sweep_waiting   # idle: close out merged or closed tickets so they never show as open
  echo "Factory at $ROOT"
  if [ -d "$STATE/lock" ]; then echo "running: yes (pid $(cat "$STATE/lock/pid" 2>/dev/null))"; else echo "running: no"; fi
  [ -f "$STATE/PAUSE" ] && echo "PAUSE flag: on (factory resume to clear)"
  [ -f "$STATE/paused.json" ] && echo "quota pause until $(date -r "$(jq -r .until "$STATE/paused.json")" '+%a %d %b %H:%M'): $(jq -r .why "$STATE/paused.json")"
  [ -f "$STATE/run.json" ] && echo "run in progress: $(cat "$STATE/run.json")"
  echo "tickets:"
  for f in "$STATE"/tickets/[0-9]*.json; do [ -f "$f" ] || continue; n="$(basename "$f" .json)"; st="$(tget "$n" status)"
    case "$st" in done|abandoned) hidden=$((hidden+1)); [ "$all" = 1 ] || continue;; esac
    # Only open tickets are checked against GitHub: a closed issue means this local state is stale.
    closed=""; case "$st" in done|abandoned) ;; *) [ "$(gh issue view "$n" -R "$REPO" --json state -q .state 2>/dev/null)" = CLOSED ] && closed=" (issue closed on GitHub, state stale)";; esac
    reason="$(tget "$n" reason | head -n 1 | cut -c1-80)"; pr="$(tget "$n" pr)"
    echo "  #$n $(tget "$n" title | cut -c1-40) [$st]${pr:+ PR:$pr}$closed${reason:+ - $reason}"; done
  [ "$all" = 1 ] || echo "  ($hidden done/abandoned hidden: status --all)"
  if claude_quota_on; then python3 "$SCRIPTS/quota.py" show 2>/dev/null; fi
}
queue_block(){   # title, lines, all, [print "none" when empty]
  local c
  [ -n "$2" ] || { [ -n "${4:-}" ] && echo "$1: none"; return 0; }
  c="$(printf '%s\n' "$2" | wc -l | tr -d ' ')"; echo "$1 ($c):"
  if [ "$3" = 1 ]; then printf '%s\n' "$2"; else printf '%s\n' "$2" | head -n 5; fi
}
labeled(){ gh issue list -R "$REPO" --label "$1" --state open --limit 200 --json number,title --jq 'sort_by(.number)|.[]|"  #\(.number) \(.title|sub(" \\(agent\\)";"")|.[0:60])"'; }
cmd_queue(){
  local all=0 ready f n pr
  [ "${1:-}" = "--all" ] && all=1
  ready="$(ready_issues)"
  queue_block "Building now" "$(labeled agent:working)" "$all"
  queue_block "Next, in build order" "$(printf '%s\n' "$ready" | awk -F'\t' '$1!="" && $2==0{printf "  #%s %s\n",$1,$3}')" "$all" none
  queue_block "Blocked by open dependencies" "$(printf '%s\n' "$ready" | awk -F'\t' '$1!="" && $2>0{printf "  #%s %s (%s open)\n",$1,$3,$2}')" "$all"
  for f in "$STATE"/tickets/[0-9]*.json; do [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = waiting ] && { pr="$(tget "$n" pr)"; echo "  #$n $(tget "$n" title | cut -c1-50) PR:$pr"; }; done | { w="$(cat)"; queue_block "PRs waiting for you" "$w" "$all"; }
  queue_block "Stuck, needs you" "$(labeled agent:stuck)" "$all"
  queue_block "Needs your answer" "$(labeled needs-info)" "$all"
  queue_block "Briefs waiting for your approval" "$(labeled brief-ready)" "$all"
  queue_block "Split umbrellas" "$(split_lines)" "$all"
  [ "$all" = 1 ] || echo "(first 5 per list; queue --all for everything)"
}
cmd_report(){ f="$(ls -t "$STATE"/reports/*.md 2>/dev/null | head -n 1)"; [ -n "$f" ] && tail -n 40 "$f" || echo "no report yet"; }
cmd_approve(){ gh issue edit "$1" -R "$REPO" --remove-label needs-triage --remove-label brief-ready --add-label ready-for-agent >/dev/null && echo "#$1 approved: ready-for-agent"; }
cmd_changes(){
  local t; t="$(cat)"; rm -f "$STATE/briefs/$1.fails"
  gh issue comment "$1" -R "$REPO" --body "Owner feedback on the brief: $t" >/dev/null || return 1
  if gh issue view "$1" -R "$REPO" --json labels --jq '.labels[].name' | grep -q '^agent:'; then echo "#$1 is already being built; comment added, brief not re-refined"; return 0; fi
  gh issue edit "$1" -R "$REPO" --remove-label brief-ready --remove-label ready-for-agent --add-label needs-triage >/dev/null && echo "#$1 sent back to the Refiner"
}
cmd_unstack(){ local t=""; [ -t 0 ] || t="$(cat)"; [ -z "$t" ] || gh issue comment "$1" -R "$REPO" --body "Owner answer: $t" >/dev/null; unstack "$1" && echo "#$1 back in the queue: /run to continue" || echo "#$1 is not stuck"; }
cmd_prep(){   # dry run of the pre-flight: no Claude session
  [ -d "$(wt_of "$1")" ] || { echo "#$1 has no worktree"; return 1; }
  prep_ticket "$1"
  case $? in 0) echo "#$1 environment already current";; 2) echo "#$1 environment refreshed (details in .factory/logs/factory.log)";; *) echo "#$1: $(tget "$1" reason)"; return 1;; esac
}
cmd_answer(){ local t; t="$(cat)"; rm -f "$STATE/briefs/$1.fails";gh issue comment "$1" -R "$REPO" --body "Owner answer: $t" >/dev/null && gh issue edit "$1" -R "$REPO" --remove-label needs-info >/dev/null && echo "#$1 answer recorded"; }

# ---- pick KIND: up to 8 "N<TAB>title" lines for the chat's ticket pickers
cmd_pick(){
  local l='"\(.number)\t\(.title|sub(" \\(agent\\)";"")|.[0:48])"'
  case "${1:-}" in
    approve) gh issue list -R "$REPO" --state open --label brief-ready --limit 8 --json number,title --jq ".[]|$l";;
    answer)  gh issue list -R "$REPO" --state open --label needs-info --limit 8 --json number,title --jq ".[]|$l";;
    unstack) gh issue list -R "$REPO" --state open --label agent:stuck --limit 8 --json number,title --jq ".[]|$l";;
    merge)   gh pr list -R "$REPO" --state open --label needs-human-review --limit 8 --json number,title --jq ".[]|$l";;
    run)     ready_issues | awk -F'\t' '$1!="" && $2==0{print $1"\t"substr($3,1,48)}' | head -n 8;;
    revert)  gh pr list -R "$REPO" --state merged --limit 30 --json title,headRefName \
               --jq '.[]|select(.headRefName|test("^agent/[0-9]+$"))|"\(.headRefName|ltrimstr("agent/"))\t\(.title|.[0:48])"' | head -n 6;;
    *) echo "usage: pick approve|answer|unstack|merge|run|revert" >&2; return 2;;
  esac
}
