# factory module: implement, fix and checks stages. Sourced by factory.sh, never run on its own.
stage_implement(){
  local n="$1" wt sid resume="" prompt rc rb attempt rebased=""; wt="$(wt_of "$n")"
  prep_ticket "$n"; rb=$?; [ $rb -eq 1 ] && return 34; [ $rb -eq 3 ] && return 35
  [ $rb -eq 2 ] && rebased=1
  sid="$(tget "$n" impl_sid)"
  if [ -z "$sid" ]; then sid="$(newid)"; tset "$n" impl_sid "$sid"; else resume=1; fi
  prompt="/implement #$n${NL}Factory rules: read the brief and the owner's comments first (gh issue view $n --comments). Work only on this issue. Write tests named after the acceptance criteria IDs (e.g. 'AC1: ...'). For each AC test, break the line it guards, run only that test, confirm it fails, restore the line, and list the mutation-checked ACs in the commit body (see 'Tests that prove nothing' in CODING_STANDARDS.md). Follow CODING_STANDARDS.md, ARCHITECTURE.md, REVIEW.md and CLAUDE.md. Put each new file where ARCHITECTURE's 'Where does X go?' table and folder rule say, name it for its one job, and split a file or folder before it passes its cap (CODING_STANDARDS §1, §4); never add an eslint-disable for a size or complexity rule. Do NOT run the code-review step: the factory runs an independent review. Do not push. Commit to the current branch (conventional commit message, mention #$n). If you are blocked (missing information, a package not on the allowlist), stop and write the reason to .factory-blocked.md instead of guessing. The factory prepares the environment before every session: the branch is on current origin/main, .env.local is present, $PROJECT_DB_NOTE, and E2E_PORT is a port only this session uses (Playwright starts its own server there). Do not fetch, rebase, or start or kill servers yourself."
  for attempt in 1 2; do
    if [ -n "$resume" ]; then
      prompt="Continue the task where you stopped. First re-read the issue comments (gh issue view $n --comments): the owner may have answered. Same rules as before: finish, run $PROJECT_CHECK_WORDS, commit."
      [ -n "$rebased" ] && prompt="$prompt The factory just refreshed the environment (branch rebased onto current origin/main, env files, local database): re-check anything you reported as missing."
    fi
    local model="$MODEL_IMPL" effort="${FACTORY_EFFORT:-}"
    [ -n "$resume" ] && { model="$MODEL_FIX"; effort="$EFFORT_FIX"; }
    FACTORY_EFFORT="$effort" FACTORY_STOP_CHECKS=1 AGENT_ROLE=implement run_agent_ui "$n" implement "$wt" "$sid" "$model" "$IMPL_TIMEOUT" "$ALLOW_IMPL" "$prompt" "$resume"; rc=$?
    record_run "$n" implement
    if limit_hit "$LAST_OUT"; then pause_for_limit "$n" implement; return 20; fi
    if [ -s "$wt/.factory-blocked.md" ]; then
      # main, the env files or the database may have been stale: one rerun on a fresh environment before calling it blocked
      if [ "$attempt" = 1 ]; then
        prep_ticket "$n"; rb=$?
        if [ $rb -eq 2 ]; then
          rm "$wt/.factory-blocked.md"
          resume=1; rebased=1; log "#$n blocked on a stale environment: refreshed, rerunning implement"; continue
        fi
        [ $rb -eq 1 ] && return 34; [ $rb -eq 3 ] && return 35
      fi
      tset "$n" reason "blocked: $(head -c 300 "$wt/.factory-blocked.md" | tr '\n' ' ' | sed 's/ *$//')"; return 34
    fi
    break
  done
  [ $rc -eq 142 ] && { tset "$n" reason "implement timed out"; return 31; }
  [ $rc -ne 0 ] && { tset "$n" reason "implement failed (rc=$rc)"; return 32; }
  has_commits "$n" || { tset "$n" reason "no commits made"; return 33; }
}

run_fixer(){
  local n="$1" prompt="$2" sid rc; sid="$(newid)"
  prep_ticket "$n"; case $? in 1) return 34;; 3) return 35;; esac
  # where this fix starts, taken after the rebase so the re-review diff holds the fix and nothing from main. Kept across the
  # fix sessions of one review round (a checks fix after a review fix belongs to the same diff); stage_review clears it at each verdict.
  [ -n "$(tget "$n" fix_base)" ] || tset "$n" fix_base "$(git -C "$(wt_of "$n")" rev-parse HEAD 2>/dev/null)"
  FACTORY_EFFORT="$EFFORT_FIX" FACTORY_STOP_CHECKS=1 AGENT_ROLE=fix run_agent_ui "$n" implement "$(wt_of "$n")" "$sid" "$MODEL_FIX" "$IMPL_TIMEOUT" "$ALLOW_IMPL" "$prompt"; rc=$?
  record_run "$n" fix
  if limit_hit "$LAST_OUT"; then pause_for_limit "$n" fix; return 20; fi
  [ $rc -eq 0 ] || { tset "$n" reason "fixer failed (rc=$rc)"; return 51; }
}

# the FAIL: lines of a checks log (the real cause); the log tail only when there are none
check_failures(){ local f="$1" k="${2:-10}" l; l="$(grep '^FAIL:' "$f" | head -n "$k")"; if [ -n "$l" ]; then printf '%s\n' "$l"; else tail -n "$k" "$f"; fi; }

stage_checks(){
  local n="$1" wt round=0 out rc; wt="$(wt_of "$n")"
  ensure_docker || return 1
  prep_ticket "$n"; case $? in 1) return 34;; 3) return 35;; esac
  while :; do
    out="$STATE/logs/checks-$n-$round.log"
    if with_timeout "$CHECKS_TIMEOUT" "$SCRIPTS/checks.sh" "$wt" "$n" >"$out" 2>&1; then
      grep -q '^FLAKY' "$out" && { tset "$n" flaky 1; log "#$n checks: the tests passed only on rerun (flaky)"; }
      return 0
    fi
    if [ "$round" -ge "$FIX_ROUNDS" ]; then tset "$n" reason "checks failing: $(check_failures "$out" 3 | tr '\n' ' ' | sed 's/ *$//')"; return 50; fi
    round=$((round+1))
    run_fixer "$n" "These checks failed. Fix the causes, do not weaken or skip the checks. Commit the fix.${NL}Failed checks:${NL}$(check_failures "$out" 10)${NL}${NL}Log tail:${NL}$(tail -n 120 "$out")"; rc=$?
    [ $rc -eq 0 ] || return $rc
  done
}

