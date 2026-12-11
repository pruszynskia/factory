# factory module: PR stage and PR comments. Sourced by factory.sh, never run on its own.
stage_pr(){
  local n="$1" wt body sid pr prnum; wt="$(wt_of "$n")"; body="$wt/.pr-body.md"; sid="$(newid)"
  if [ -n "$(tget "$n" pr)" ]; then   # after a rescue the PR already exists: just push the new commits
    git -C "$wt" push -q --force-with-lease origin "agent/$n" || { tset "$n" reason "push failed"; return 70; }
    pr_gates "$n"; pr_flush "$n"
    log "#$n pushed to PR #$(tget "$n" pr)"; return 0
  fi
  rm -f "$body"
  AGENT_ROLE=pr run_agent "$wt" "$sid" "$MODEL_LIGHT" 600 "$ALLOW_PR" "/pr${NL}Write the pull request body for this branch (vs origin/main, issue #$n) to .pr-body.md using the pr skill template." ; record_run "$n" pr
  if limit_hit "$LAST_OUT"; then pause_for_limit "$n" pr; return 20; fi
  [ -s "$body" ] || echo "Implements #$n" >"$body"
  { echo; ac_table "$n" "$wt"; echo; echo "Risk: $(tget "$n" risk)${NL}$([ -n "$(tget "$n" risk_files)" ] && echo "High-risk files: $(tget "$n" risk_files)")"; [ -n "$(tget "$n" review_notes)" ] && { echo; echo "## Reviewer notes"; tget "$n" review_notes; }; echo; echo "Closes #$n"; } >>"$body"
  git -C "$wt" push -q -u --force-with-lease origin "agent/$n" || { tset "$n" reason "push failed"; return 70; }
  pr="$(gh pr create -R "$REPO" --head "agent/$n" --base main --title "$(tget "$n" title) (#$n)" --body-file "$body")" || { tset "$n" reason "gh pr create failed"; return 71; }
  prnum="${pr##*/}"; tset "$n" pr "$prnum"
  [ "$(tget "$n" risk)" = high ] && gh pr edit "$prnum" -R "$REPO" --add-label risk:high >/dev/null 2>&1   # needs-human-review is added only when the PR is held (stage_merge)
  gh issue edit "$n" -R "$REPO" --add-label agent:pr-open --remove-label agent:working >/dev/null 2>&1
  pr_gates "$n"; pr_flush "$n"
  log "#$n PR #$prnum opened"
}

finish_cleanup(){
  local n="$1" wt; wt="$(wt_of "$n")"
  gh issue edit "$n" -R "$REPO" --remove-label agent:pr-open >/dev/null 2>&1
  git -C "$ROOT" worktree remove --force "$wt" >/dev/null 2>&1
  git -C "$ROOT" branch -D "agent/$n" >/dev/null 2>&1
  tset "$n" status done; tset "$n" reason ""
}

# ---- PR comments: gate results and review findings are queued per ticket and posted as soon as the PR exists
pr_note(){ mkdir -p "$STATE/prc"; printf '%s\n\n' "$2" >>"$STATE/prc/$1.md"; }
pr_gates(){   # <n> [checks log]: what the last checks run proved
  local n="$1" f="${2:-}"
  [ -n "$f" ] || f="$(ls -t "$STATE"/logs/checks-"$n"-*.log 2>/dev/null | head -n 1)"
  [ -n "$f" ] && [ -f "$f" ] || return 0
  pr_note "$n" "**Gates** on $(git -C "$(wt_of "$n")" rev-parse --short HEAD 2>/dev/null): $(tail -n 1 "$f")${NL}$(grep -E '^(== |FLAKY|SKIP|FAIL)' "$f" | sed -E 's/^== /- /; s/^(FLAKY|SKIP|FAIL)/  - \1/')"
}
pr_review(){   # <n> <stage> <fix round>: the verdict in the worktree's .review.json
  local n="$1" f; f="$(wt_of "$1")/.review.json"
  [ -f "$f" ] || return 0
  pr_note "$n" "**$2** (after $3 fix round(s)): $(jq -r '.blocking|length' "$f") blocking${NL}$(jq -r '((.blocking|map("- blocking: "+.))+((.notes // [])|map("- note: "+.)))|join("\n")' "$f")"
}
pr_flush(){
  local n="$1" pr f; pr="$(tget "$1" pr)"; f="$STATE/prc/$1.md"
  [ -n "$pr" ] && [ -s "$f" ] || return 0
  { echo "🤖 factory report"; echo; cat "$f"; } >"$STATE/prc/$n.posted.md"
  gh pr comment "$pr" -R "$REPO" --body-file "$STATE/prc/$n.posted.md" >/dev/null 2>&1 && : >"$f"
  return 0
}

