# factory module: merge policy, main verification, merge stage. Sourced by factory.sh, never run on its own.
# ---- merge policy
merge_high_on(){ [ "$AUTO_MERGE_HIGH" = 1 ] && [ ! -f "$STATE/AUTO_MERGE_HIGH_OFF" ]; }
# the branch makes a change that destroys data (the project decides what that means: project/hooks.sh)
destructive_sql(){ proj_destructive "$1"; }
hold(){ gh pr edit "$(tget "$1" pr)" -R "$REPO" --add-label needs-human-review >/dev/null 2>&1; waiting "$1" "$2"; }
# every automatic revert is counted; 3 in 7 days means the gates are letting bad merges through: risk:high goes back to the owner
record_revert(){
  local k
  echo "$(now) $1" >>"$STATE/reverts.log"
  k="$(awk -v t="$(( $(now) - 7*86400 ))" '$1>=t' "$STATE/reverts.log" | grep -c .)"
  if [ "$k" -ge 3 ] && merge_high_on; then
    echo "$(date '+%F %T') $k reverts in 7 days" >"$STATE/AUTO_MERGE_HIGH_OFF"
    notify "🧯 $k merges were reverted in 7 days. Auto-merge of risk:high PRs is now off: they wait for you again. To turn it back on, delete $STATE/AUTO_MERGE_HIGH_OFF"
  fi
}

verify_env_fail(){
  log "#$1 post-merge verification: $2 (see main-verify-$1.log); not reverting"
  auto_pause env "#$1 merged, but main could not be verified: $2"
}
# main_green <checkout> <base> <log>: the gates on a checkout of main, with one retry (flaky test, transient error).
# 0 = green, 1 = red, 2 = could not tell (timeout or environment error; VERIFY_WHY says which): never the merge's fault
main_green(){
  local v="$1" base="$2" lg="$3" i rc
  for i in 1 2; do
    ( cd "$v" && with_timeout "$VERIFY_TIMEOUT" env REQUIRE_STACK=1 "$SCRIPTS/gates.sh" "$base" ) >>"$lg" 2>&1; rc=$?
    [ $rc -eq 0 ] && return 0
    [ $rc -eq 142 ] && { VERIFY_WHY="gates timed out after ${VERIFY_TIMEOUT}s"; return 2; }
  done
  if tail -n 200 "$lg" | grep -qE "$PROJECT_ENV_ERR_RE"; then VERIFY_WHY="environment error"; return 2; fi
  return 1
}
# verify_main <n>: the gates on main after the merge of the ticket's PR. 0 = main is fine, or could not be judged (paused, nothing reverted).
# 1 = the merge broke main. Then the merge commit, and only a known merge commit, is reverted; the push is checked; the ticket forgets its
# spent PR; main is verified again, and the factory pauses only when the revert failed or main is still red.
verify_main(){
  local n="$1" v="$WT_BASE/main-verify" lg mc pr rc base   # lg is set below: "$n" is not yet visible inside this local line
  lg="$STATE/logs/main-verify-$n.log"; pr="$(tget "$n" pr)"
  git -C "$ROOT" fetch -q origin main
  [ -d "$v" ] && git -C "$ROOT" worktree remove --force "$v" >/dev/null 2>&1
  git -C "$ROOT" worktree add -q --detach "$v" origin/main || return 0   # cannot verify: do not block
  mc="$(gh pr view "$pr" -R "$REPO" --json mergeCommit --jq '.mergeCommit.oid // empty' 2>/dev/null)"
  [ -z "$mc" ] || git -C "$v" merge-base --is-ancestor "$mc" HEAD 2>/dev/null || mc=""   # only a commit that is really on main
  # a failed install or an environment error is not the PR's fault: never revert for it
  if ! proj_install "$v" >"$lg" 2>&1; then verify_env_fail "$n" "install failed"; return 0; fi
  base="${mc:+$mc^}"; base="${base:-origin/main~1}"   # the merged PR's own changes
  main_green "$v" "$base" "$lg"; rc=$?
  [ $rc -eq 0 ] && return 0
  [ $rc -eq 2 ] && { verify_env_fail "$n" "$VERIFY_WHY"; return 0; }
  if [ -z "$mc" ]; then
    auto_pause red "#$n: main is red after the merge and the merge commit is unknown"
    notify --buttons "$BTN_RED" "🚨 #$n: main is red after the merge of PR #$pr, and its merge commit could not be found, so nothing was reverted. Revert it by hand, then: factory resume. Log: $lg"
    return 1
  fi
  if ! ( cd "$v" && git fetch -q origin main && git checkout -q --detach origin/main && git revert --no-edit "$mc" && git push -q origin HEAD:main ) >>"$lg" 2>&1; then
    auto_pause red "#$n: main is red after the merge and the revert failed"
    notify --buttons "$BTN_RED" "🚨 #$n: main is red after the merge of PR #$pr, and the automatic revert failed. Revert $mc by hand, then: factory resume. Log: $lg"
    return 1
  fi
  log "#$n main broke after the merge of PR #$pr: reverted $mc"
  tset "$n" pr ""; tset "$n" done_pr ""   # that PR is spent: a later attempt opens a new one
  gh issue reopen "$n" -R "$REPO" >/dev/null 2>&1
  gh issue create -R "$REPO" --label bug --title "Main broken after #$n; merge reverted" --body "The gates failed on main after merging PR #$pr. The merge ($mc) was reverted automatically. Log: $lg" >/dev/null 2>&1
  record_revert "$n"
  # the revert must leave main green; compared with the commit before the merge the tree is unchanged, so only the whole-tree gates decide
  proj_install "$v" >>"$lg" 2>&1
  main_green "$v" "$mc^" "$lg"; rc=$?
  if [ $rc -eq 0 ]; then digest_note reverted "#$n: main broke after the merge of PR #$pr; reverted, main is green again, bug issue open" "$n"
  else auto_pause red "#$n: the merge of PR #$pr was reverted but main is still not green"; notify --buttons "$BTN_RED" "🚨 #$n: the merge of PR #$pr was reverted, but main is still not green (${VERIFY_WHY:-gates failed}). Factory paused. Log: $lg"; fi
  return 1
}

# gh exits non-zero when a PR has no checks yet, so read its text, not the pipeline status (pipefail)
no_checks(){ local o; o="$(gh pr checks "$1" -R "$REPO" 2>&1)"; printf '%s' "$o" | grep -qi "no checks reported"; }
# Codes: 40 waiting for you, 80 CI failed, 81 merge refused, 82 not mergeable onto main (conflict, checks fail after the rebase, push failed), 83 main broke and the merge was reverted
stage_merge(){
  local n="$1" wt pr i rc rb out sha k; wt="$(wt_of "$n")"; pr="$(tget "$n" pr)"
  tset "$n" hold ""
  if [ "$(tget "$n" risk)" = high ] && ! merge_high_on; then hold "$n" "risk:high, needs your review and merge"; return 40; fi
  if [ "$AUTO_MERGE" != 1 ] || ! ls "$wt"/.github/workflows/*.yml >/dev/null 2>&1; then waiting "$n" "auto-merge off or no CI workflow yet"; return 40; fi
  if [ "$HOLD_DESTRUCTIVE_SQL" = 1 ] && destructive_sql "$wt"; then tset "$n" hold sql; hold "$n" "a migration has DROP, TRUNCATE or switches row level security off: yours to review and merge"; return 40; fi
  # the branch must sit on current main, and what merges must be exactly what the gates saw
  refresh_base "$n"; rb=$?
  [ $rb -ne 1 ] || return 82   # conflict: refresh_base set the reason
  if [ $rb -eq 2 ]; then
    out="$STATE/logs/checks-$n-merge.log"
    # no fixer here: a fix after the review would merge unreviewed code. A failure goes to the Rescuer, whose commits are re-reviewed.
    if ! { ensure_docker && with_timeout "$CHECKS_TIMEOUT" "$SCRIPTS/checks.sh" "$wt" "$n" >"$out" 2>&1; }; then
      tset "$n" reason "checks fail after the rebase onto main: $(check_failures "$out" 3 2>/dev/null | tr '\n' ' ' | sed 's/ *$//')"; return 82
    fi
    git -C "$wt" push -q --force-with-lease origin "agent/$n" || { tset "$n" reason "push after the rebase onto main failed"; return 82; }
    log "#$n rebased onto main before the merge; checks passed again"
    pr_note "$n" "Rebased onto current main before the merge."; pr_gates "$n" "$out"
  fi
  pr_flush "$n"
  sha="$(git -C "$wt" rev-parse HEAD 2>/dev/null)"; [ -n "$sha" ] || { tset "$n" reason "no worktree to merge from"; return 82; }
  for i in 1 2 3 4 5 6; do no_checks "$pr" || break; sleep "${CI_POLL:-15}"; done
  if no_checks "$pr"; then
    k=$(( $(tget "$n" ci_retries || echo 0) + 1 )); tset "$n" ci_retries "$k"
    if [ "$k" -le "$CI_RETRIES" ]; then   # GitHub is slow to start CI: try again later, quietly
      tset "$n" hold ci; tset "$n" retry_at "$(( $(now) + CI_RETRY_MIN * 60 ))"; tset "$n" status waiting
      log "#$n CI reported no checks: retry $k of $CI_RETRIES in $CI_RETRY_MIN min"; return 40
    fi
    waiting "$n" "CI reported no checks after $CI_RETRIES retries"; return 40
  fi
  with_timeout "$CI_TIMEOUT" gh pr checks "$pr" -R "$REPO" --watch --fail-fast >"$STATE/logs/ci-$n.log" 2>&1; rc=$?
  [ $rc -eq 0 ] || { tset "$n" reason "CI failed or timed out (rc=$rc), see logs/ci-$n.log"; return 80; }
  # --match-head-commit: GitHub merges only if the PR head is still the commit checked and reviewed here
  gh pr merge "$pr" -R "$REPO" --squash --match-head-commit "$sha" >/dev/null 2>&1 || { tset "$n" reason "gh pr merge refused (PR head is not $sha, or not mergeable)"; return 81; }
  git -C "$ROOT" push origin --delete "agent/$n" >/dev/null 2>&1 || true
  if ! verify_main "$n"; then tset "$n" reason "merged, main broke, merge reverted"; return 83; fi
  finish_cleanup "$n"
  digest_note merged "#$n $(tget "$n" title)" "$n"
}

# ensure_wt <n>: a waiting ticket whose worktree is gone gets it back from its pushed branch
ensure_wt(){
  local n="$1" wt; wt="$(wt_of "$1")"
  [ -d "$wt" ] && return 0
  git -C "$ROOT" fetch -q origin "agent/$n" 2>/dev/null || return 1
  mkdir -p "$WT_BASE"; git -C "$ROOT" worktree add -q -B "agent/$n" "$wt" "origin/agent/$n" >/dev/null 2>&1 || return 1
  proj_install "$wt" >"$STATE/logs/install-$n.log" 2>&1
}
# requeue_waiting [only]: waiting PRs go back to stage_merge, oldest PR first (they collide in merge order: migration versions):
# risk:high ones once auto-merge covers them, and any whose CI retry is due. PRs held for destructive SQL stay held. 20 = paused, stop the run
requeue_waiting(){
  local only="${1:-}" f n r rc
  for n in $(for f in "$STATE"/tickets/[0-9]*.json; do
      [ -f "$f" ] || continue; n="$(basename "$f" .json)"
      [ "$(tget "$n" status)" = waiting ] && [ -n "$(tget "$n" pr)" ] || continue
      if [ "$(tget "$n" hold)" = ci ]; then r="$(tget "$n" retry_at)"; [ "$(now)" -ge "${r:-0}" ] || continue
      else merge_high_on && [ "$(tget "$n" risk)" = high ] || continue
        [ "$HOLD_DESTRUCTIVE_SQL" = 1 ] && [ "$(tget "$n" hold)" = sql ] && continue
      fi
      echo "$(tget "$n" pr) $n"
    done | sort -n | awk '{print $2}'); do
    [ -z "$only" ] || [ "$n" = "$only" ] || continue
    ensure_wt "$n" || { log "#$n waiting PR #$(tget "$n" pr): no worktree and its branch could not be fetched; left for you"; continue; }
    log "#$n waiting PR #$(tget "$n" pr): back to the merge stage"
    tset "$n" status active; tset "$n" done_merge ""
    do_ticket "$n"; rc=$?
    [ $rc -eq 20 ] && return 20
    [ -f "$STATE/PAUSE" ] && return 20
  done
  return 0
}
# a PR waiting for a CI retry keeps the saved run alive, so the tick comes back for it
ci_retry_pending(){
  local f n
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = waiting ] && [ "$(tget "$n" hold)" = ci ] && return 0
  done
  return 1
}

