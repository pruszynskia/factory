# factory module: Rescuer. Sourced by factory.sh, never run on its own.
# ---- Rescuer: one Opus session per ticket, after the immediate retry failed and before the ticket is marked stuck
# Only for (stage, code) pairs where a fresh diagnosis can help; claim, pr, quota, budget and human-wait codes never get here.
rescuable(){ case "$1:$2" in implement:3[1-4]|checks:5[01]|review:6[0-2]|pr:7[01]|merge:8[0-3]) return 0;; esac; return 1; }

# tail of whatever evidence the failed stage left behind
rescue_evidence(){
  local n="$1" st="$2" wt="$3" f
  case $st in
    checks) f="$(ls -t "$STATE"/logs/checks-"$n"-*.log 2>/dev/null | head -n 1)"; [ -z "$f" ] || { echo "Last checks log (tail):"; tail -n 80 "$f"; };;
    review) [ ! -f "$wt/.review.json" ] || { echo "Blocking review findings:"; jq -r '.blocking|map("- "+.)|join("\n")' "$wt/.review.json" 2>/dev/null; };;
    merge)  f="$STATE/logs/ci-$n.log"; [ ! -f "$f" ] || { echo "CI log (tail):"; tail -n 80 "$f"; };;
  esac
  local behind; behind="$(git -C "$wt" rev-list --count HEAD..origin/main 2>/dev/null || echo 0)"
  [ "$behind" -eq 0 ] || echo "Branch is $behind commits behind origin/main."
  [ ! -s "$wt/.factory-blocked.md" ] || { echo "Blocked file (.factory-blocked.md):"; head -c 3000 "$wt/.factory-blocked.md"; }
  f="$(jq -r --arg n "$n" 'select(.ticket==$n)|.denied[]?' "$STATE/runs.jsonl" 2>/dev/null | sort -u | head -n 20)"
  [ -z "$f" ] || { echo "Tool calls the allowlist denied on this ticket:"; echo "$f"; }
  return 0
}

# rescue budget: "rescued" lists the stages already rescued. Max 2 per ticket, never the same stage twice.
rescue_budget(){ local n="$1" st="$2" r w=0 x; r="$(tget "$n" rescued)"; for x in $r; do [ "$x" = 1 ] && x=any; w=$((w+1)); [ "$x" = "$st" ] && return 1; done; [ "$w" -lt 2 ]; }

# rescue <n> <stage> <rc>: 0 = fixed (caller reruns the ticket), 99 = not eligible or no usable verdict handled by caller, else the code do_ticket returns (20 paused, 30 stuck, 45 parked)
rescue(){
  local prev_rescued n="$1" st="$2" code="$3" wt sid prompt why head0 head1 rc verdict diag btitle bbody res m plabels labels l body f
  [ "$RESCUE" = 1 ] && rescue_budget "$n" "$st" && rescuable "$st" "$code" || return 99
  quota_gate || return 20
  wt="$(wt_of "$n")"; why="$(tget "$n" reason)"
  prev_rescued="$(tget "$n" rescued)"
  tset "$n" rescued "$(printf '%s %s' "$(tget "$n" rescued | sed 's/^1$//')" "$st" | sed 's/^ *//')"
  rm -f "$wt/.rescue.json"
  prep_ticket "$n"; [ $? -eq 3 ] && { mark_stuck "$n" "$(tget "$n" reason)"; return 30; }   # a conflict is left for the Rescuer: the evidence shows how far behind it is
  head0="$(git -C "$wt" rev-parse HEAD 2>/dev/null)"; sid="$(newid)"
  log "#$n stage $st failed (code $code): rescue session ($MODEL_RESCUE)"
  prompt="You are the Rescuer for issue #$n. The automated pipeline failed and has already retried once. You work in the ticket worktree on branch agent/$n.${NL}Failed stage: $st (code $code). Reason: $why${NL}${NL}$(rescue_evidence "$n" "$st" "$wt")${NL}${NL}Commits on this branch (git log origin/main..HEAD):${NL}$(git -C "$wt" log --oneline origin/main..HEAD 2>/dev/null | head -n 40)${NL}${NL}Read the issue and its comments first: gh issue view $n --comments. For a merge failure also use gh pr view and gh pr checks.${NL}${NL}Rules: diagnose the root cause before changing anything. Never weaken, skip or delete tests or checks to get green. Never edit the guardrail files (paths matching $PROJECT_GUARDRAILS_RE). Commit any fix (small commits); run $PROJECT_CHECK_WORDS before you say it is fixed. Do not push.${NL}Finish by writing .rescue.json: {\"verdict\":\"fixed|blocker|human|environment\",\"diagnosis\":\"2-5 sentences\",\"blocker\":{\"title\":\"...\",\"body\":\"...\"}}.${NL}- fixed: you committed a fix and checks pass.${NL}- blocker: the ticket cannot be done until separate work exists (a missing feature, schema or decision elsewhere); describe that work in blocker.title and blocker.body, written as a brief for a new issue.${NL}- human: needs the owner's judgement (unclear brief, product rule conflict, repeated failure you cannot explain).${NL}- environment: the machine or a service is broken (Docker, network, disk, auth), not the code, or a command you need is denied: name the command in the diagnosis.${NL}The factory prepared the environment before this session: branch rebased onto origin/main, $PROJECT_RESCUE_ENV_NOTE, E2E_PORT set to a port only this session uses. Do not fetch, rebase, or start or kill servers."
  FACTORY_EFFORT="$EFFORT_RESCUE" FACTORY_STOP_CHECKS=1 AGENT_ROLE=rescue run_agent_ui "$n" rescue "$wt" "$sid" "$MODEL_RESCUE" "$RESCUE_TIMEOUT" "$ALLOW_RESCUE" "$prompt"; rc=$?
  record_run "$n" rescue
  if limit_hit "$LAST_OUT"; then tset "$n" rescued "$prev_rescued"; pause_for_limit "$n" rescue; return 20; fi
  f="$wt/.rescue.json"
  if [ $rc -ne 0 ] || ! verdict="$(jq -r '.verdict // empty' "$f" 2>/dev/null)" || ! diag="$(jq -r '.diagnosis // empty' "$f" 2>/dev/null)" || [ -z "$diag" ]; then
    verdict=human; diag="the rescue session ended without a usable .rescue.json (rc=$rc)"
  fi
  case "$verdict" in
    fixed)
      head1="$(git -C "$wt" rev-parse HEAD 2>/dev/null)"
      if [ -z "$head1" ] || [ "$head0" = "$head1" ]; then verdict=human; diag="rescue said fixed but made no new commits: $diag"
      else
        rm -f "$wt/.factory-blocked.md"
        tset "$n" done_checks ""; tset "$n" done_review ""; tset "$n" reason ""
        [ "$st" != implement ] || tset "$n" done_implement ""
        [ -z "$(tget "$n" pr)" ] || tset "$n" done_pr ""   # PR exists: stage_pr only pushes the new commits
        gh issue comment "$n" -R "$REPO" --body "🤖 factory: rescued ($st, code $code). $diag" >/dev/null 2>&1
        digest_note rescued "#$n rescued ($st): $diag" "$n"
        return 0
      fi;;
    blocker)
      btitle="$(jq -r '.blocker.title // empty' "$f" 2>/dev/null)"; bbody="$(jq -r '.blocker.body // empty' "$f" 2>/dev/null)"
      if [ -z "$btitle" ] || [ -z "$bbody" ]; then verdict=human; diag="rescue found a blocker but gave no title or body: $diag"
      else
        plabels="$(gh issue view "$n" -R "$REPO" --json labels --jq '.labels[].name' 2>/dev/null </dev/null)"; labels=needs-triage
        for l in $PROJECT_CARRY_LABELS no-auto; do printf '%s\n' "$plabels" | grep -qx "$l" && labels="$labels,$l"; done
        res="$(ensure_issue "rescue-of #$n" "$btitle" "$bbody${NL}${NL}Found while rescuing #$n: $diag" "$labels")"
        read -r m _ <<<"$res"
        if [ -z "$m" ]; then verdict=human; diag="rescue found a blocker but the issue could not be created: $diag"
        else
          body="$(gh issue view "$n" -R "$REPO" --json body --jq '.body // ""' 2>/dev/null </dev/null)"
          printf '%s\n\n## Blocked by\n#%s\n' "$body" "$m" >"$STATE/issues/$n.body.md"
          gh issue edit "$n" -R "$REPO" --body-file "$STATE/issues/$n.body.md" >/dev/null 2>&1
          gh issue edit "$n" -R "$REPO" --remove-label agent:working --remove-label agent:stuck --add-label ready-for-agent >/dev/null 2>&1
          tset "$n" status parked; tset "$n" done_claim ""; tset "$n" "done_$st" ""; tset "$n" reason "parked: blocked by #$m"
          gh issue comment "$n" -R "$REPO" --body "🤖 factory: parked, blocked by #$m. $diag" >/dev/null 2>&1
          digest_note parked "#$n parked behind #$m: $diag" "$n"
          return 45
        fi
      fi;;
    environment)
      mark_stuck "$n" "rescue: environment problem: $diag"
      auto_pause env "#$n: $diag"
      return 30;;
    human) ;;
    *) diag="rescue verdict unusable ('$verdict'): $diag";;
  esac
  gh issue comment "$n" -R "$REPO" --body "🤖 factory: rescue diagnosis: $diag" >/dev/null 2>&1
  mark_stuck "$n" "rescue: $diag"
  return 30
}

