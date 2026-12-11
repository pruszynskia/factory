# factory module: do_ticket, waiting, unstack, stuck retries. Sourced by factory.sh, never run on its own.
do_ticket(){
  local n="$1" st rc
  for st in claim implement checks review pr merge; do
    [ "$(tget "$n" "done_$st")" = 1 ] && continue
    case $st in implement|review) quota_gate || return 20;; esac
    "stage_$st" "$n"; rc=$?
    # one immediate retry per ticket, rebased on main; not for quota, human waits, blocked briefs, claim or merge
    case $rc in 0|20|34|35|37|38|40|62|63) ;; *)   # 38: back to triage; 35: database broken, 37: brief without ACs; 62/63: the reviewer already judged the fix, another round only burns quota
      if [ "$st" != claim ] && [ "$st" != merge ] && [ "$(tget "$n" retried)" != 1 ]; then
        tset "$n" retried 1; log "#$n stage $st failed (code $rc): retrying once"
        prep_ticket "$n" >/dev/null
        "stage_$st" "$n"; rc=$?
      fi;;
    esac
    case $rc in
      0)  tset "$n" "done_$st" 1;;
      20) return 20;;
      40) tset "$n" "done_$st" 1; return 0;;
      38) return 45;;   # back to the Refiner: neither stuck nor progress
      *)  local code=$rc
          rescue "$n" "$st" "$code"; rc=$?
          case $rc in
            0)  do_ticket "$n"; return $?;;   # fixed: done flags were cleared, run again from there (this stage is in rescued, so it is not rescued twice)
            99) mark_stuck "$n" "stage $st failed (code $code): $(tget "$n" reason)"; return 30;;
            *)  return $rc;;                  # 20 paused, 30 stuck (already marked), 45 parked
          esac;;
    esac
  done
  return 0
}

sweep_waiting(){   # waiting and stuck tickets: the owner may have merged agent/N through any PR
  local f n st
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    st="$(tget "$n" status)"
    case "$st" in waiting|stuck) ;; *) continue;; esac
    if [ -n "$(gh pr list -R "$REPO" --head "agent/$n" --state merged --json number --jq '.[0].number // empty' 2>/dev/null)" ]; then
      gh issue edit "$n" -R "$REPO" --remove-label agent:stuck >/dev/null 2>&1
      gh issue close "$n" -R "$REPO" >/dev/null 2>&1
      finish_cleanup "$n"; digest_note merged "#$n $(tget "$n" title) (merged by you)" "$n"
    elif [ "$(gh issue view "$n" -R "$REPO" --json state --jq .state 2>/dev/null)" = CLOSED ]; then
      tset "$n" status abandoned
    elif [ "$st" = waiting ] && [ "$(gh pr view "$(tget "$n" pr)" -R "$REPO" --json state --jq .state 2>/dev/null)" = CLOSED ]; then
      tset "$n" status abandoned
    fi
  done
}

# put a stuck ticket back in the pipeline: only the stage that failed runs again
unstack(){
  local n="$1"
  [ "$(tget "$n" status)" = stuck ] || return 1
  [ -n "${UNSTACK_AUTO:-}" ] || { tset "$n" stuck_attempts ""; tset "$n" final ""; }   # you unstack it: a new set of retries
  rm -f "$(wt_of "$n")/.factory-blocked.md"
  tset "$n" status active; tset "$n" reason ""; tset "$n" rescued ""
  tset "$n" review_round ""; tset "$n" review_prev ""   # your unstack buys the review a fresh set of fix rounds
  gh issue edit "$n" -R "$REPO" --remove-label agent:stuck --add-label agent:working >/dev/null 2>&1
}

# retry_stuck: a stuck ticket whose rescue budget is spent gets another go when main moved or STUCK_RETRY_HOURS passed, at most STUCK_MAX_ATTEMPTS
# times; unstack renews the Rescuer's budget for each. Then it is final and listed for you. Tickets that wait for information are not retried.
retry_stuck(){
  local f n att at sm cur
  cur="$(main_sha)"
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = stuck ] && [ "$(tget "$n" final)" != 1 ] || continue
    case "$(tget "$n" reason)" in blocked:*|"brief has no"*) continue;; esac
    att="$(tget "$n" stuck_attempts)"; att="${att:-0}"
    at="$(tget "$n" stuck_at)"; sm="$(tget "$n" stuck_main)"
    if [ -z "$at" ]; then tset "$n" stuck_at "$(now)"; tset "$n" stuck_main "$cur"; continue; fi   # stuck before this existed: the clock starts now
    [ "$att" -lt "$STUCK_MAX_ATTEMPTS" ] || { tset "$n" final 1; continue; }
    if [ "$cur" != "$sm" ] || [ $(( $(now) - at )) -ge $(( STUCK_RETRY_HOURS * 3600 )) ]; then
      tset "$n" stuck_attempts "$((att+1))"
      UNSTACK_AUTO=1 unstack "$n" && digest_note retry "#$n back in the queue (retry $((att+1)) of $STUCK_MAX_ATTEMPTS)" "$n"
    fi
  done
}
# stuck tickets whose agent:stuck label you removed go back to work (do_ticket already retried once, immediately)
unstack_tickets(){
  local f n labels
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = stuck ] || continue
    labels="$(gh issue view "$n" -R "$REPO" --json labels --jq '[.labels[].name]|join(" ")' 2>/dev/null)" || continue
    case " $labels " in
      *" agent:stuck "*) ;;
      *) unstack "$n" && digest_note unstuck "#$n back in the queue (you removed the label)" "$n";;
    esac
  done
}

# stuck tickets that never had a rescue (stuck before the Rescuer existed, or by a path that skipped it): rescue them now, while the
# blocked file and reason are still on disk. Rescue budget per ticket (rescue_budget), so this cannot loop. fixed -> active, do_ticket reruns it.
# 0 = done, 20 = quota pause or PAUSE flag raised (caller stops)
rescue_stuck(){
  local f n why st code rc
  [ "$RESCUE" = 1 ] || return 0
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = stuck ] && rescue_budget "$n" "$(printf '%s' "$(tget "$n" reason)" | sed -n 's/^stage \([a-z]*\) failed.*/\1/p')" || continue
    why="$(tget "$n" reason)"
    st="$(printf '%s' "$why" | sed -n 's/^stage \([a-z]*\) failed (code [0-9]*).*/\1/p')"
    code="$(printf '%s' "$why" | sed -n 's/^stage [a-z]* failed (code \([0-9]*\)).*/\1/p')"
    [ -n "$st" ] && [ -n "$code" ] && [ -d "$(wt_of "$n")" ] || continue
    log "#$n stuck ($st, code $code) without a rescue: rescuing"
    rescue "$n" "$st" "$code"; rc=$?
    case $rc in
      0)  tset "$n" status active
          gh issue edit "$n" -R "$REPO" --remove-label agent:stuck --add-label agent:working >/dev/null 2>&1;;
      20) return 20;;
    esac
    [ -f "$STATE/PAUSE" ] && return 20
  done
  return 0
}


# A PR the factory left waiting (human review, held, CI retry) whose checks later went red has no stage running: nobody would look at it.
# red_pr_sha <n>: prints the PR head sha when the ticket waits on a PR with a failing check that was not handled yet (one rescue try per head).
red_pr_sha(){
  local n="$1" pr sha; pr="$(tget "$n" pr)"
  [ "$(tget "$n" status)" = waiting ] && [ -n "$pr" ] || return 1
  [ "$(gh pr checks "$pr" -R "$REPO" --json bucket --jq 'any(.[]; .bucket=="fail")' 2>/dev/null </dev/null)" = true ] || return 1
  sha="$(gh pr view "$pr" -R "$REPO" --json headRefOid --jq .headRefOid 2>/dev/null </dev/null)"
  [ -n "$sha" ] && [ "$(tget "$n" red_sha)" != "$sha" ] && echo "$sha"
}
red_pr_any(){ local f n; for f in "$STATE"/tickets/[0-9]*.json; do [ -f "$f" ] || continue; n="$(basename "$f" .json)"; red_pr_sha "$n" >/dev/null && return 0; done; return 1; }
# rescue_red_prs: send each such PR to the Rescuer as a merge-stage CI failure (code 80). The rescue budget (max 2 per ticket, never the same
# stage twice) caps it; a spent budget leaves the PR to you with a digest line. fixed -> the ticket reruns and pushes the fix to the PR.
# 0 = done, 20 = quota pause or PAUSE flag raised (caller stops)
rescue_red_prs(){
  local f n pr sha run rc
  [ "$RESCUE" = 1 ] || return 0
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"; pr="$(tget "$n" pr)"
    sha="$(red_pr_sha "$n")" || continue
    ensure_wt "$n" || continue
    tset "$n" red_sha "$sha"
    run="$(gh pr checks "$pr" -R "$REPO" --json bucket,link --jq '[.[]|select(.bucket=="fail")][0].link // ""' 2>/dev/null </dev/null | sed -n 's#.*/runs/\([0-9]*\).*#\1#p')"
    { gh pr checks "$pr" -R "$REPO" 2>&1 </dev/null; [ -z "$run" ] || gh run view "$run" -R "$REPO" --log-failed 2>&1 </dev/null | sed 's/\x1b\[[0-9;]*m//g' | tail -n 200; } >"$STATE/logs/ci-$n.log"
    tset "$n" reason "CI failed on the waiting PR #$pr, see logs/ci-$n.log"
    log "#$n waiting PR #$pr has a failing check: rescue"
    rescue "$n" merge 80; rc=$?
    case $rc in
      0)  tset "$n" status active; do_ticket "$n"; rc=$?;;
      99) digest_note red "#$n PR #$pr is red and the rescue budget is spent: yours" "$n";;
    esac
    [ $rc -eq 20 ] && return 20
    [ -f "$STATE/PAUSE" ] && return 20
  done
  return 0
}
