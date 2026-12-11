# factory module: ticket pipeline: stuck, blockers, claim, base refresh. Sourced by factory.sh, never run on its own.
# ---- ticket pipeline. Stage return codes: 0 ok, 20 paused (quota), 40 waiting for human, other = stuck
mark_stuck(){
  local n="$1" why="$2"
  local att; att="$(tget "$n" stuck_attempts)"; att="${att:-0}"
  tset "$n" status stuck; tset "$n" reason "$why"; tset "$n" stuck_at "$(now)"; tset "$n" stuck_main "$(git -C "$ROOT" rev-parse origin/main 2>/dev/null)"
  gh issue edit "$n" -R "$REPO" --add-label agent:stuck --remove-label agent:working >/dev/null 2>&1
  gh issue comment "$n" -R "$REPO" --body "🤖 factory: stuck (attempt $((att+1)) of $((STUCK_MAX_ATTEMPTS+1))). $why. Branch: agent/$n" >/dev/null 2>&1
  git -C "$(wt_of "$n")" push -q -u origin "agent/$n" >/dev/null 2>&1 || true
  if [ "$att" -ge "$STUCK_MAX_ATTEMPTS" ]; then   # out of retries: the owner's now. The reply flow of this message sends the answer to the ticket
    tset "$n" final 1; notify --buttons "[[\"🔁 Retry\",\"unstack:$n\"],[\"🛠 Ask the agent to fix it\",\"fix:$n\"],$(issue_btn "$n")]" "⚠️ #$n stuck: $why${NL}Tap Retry, ask the agent to fix it, or reply with a hint."
  else digest_note stuck "#$n stuck, will be retried (attempt $((att+1))/$((STUCK_MAX_ATTEMPTS+1))): $why" "$n"; fi
}
waiting(){ tset "$1" status waiting; digest_note waiting "#$1 PR #$(tget "$1" pr) waits for you: $2" "$1"; }
has_commits(){ [ "$(git -C "$(wt_of "$1")" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)" -gt 0 ]; }

# "## Blocked by" refs in a brief that are still open: "#12 #14", empty when none. Only lines holding nothing but refs count; prose ("#9 for a real run only") is advisory
open_blockers(){
  local r out=""
  for r in $(printf '%s\n' "$1" | awk '/^## /{f=($0 ~ /^## Blocked by/);next} f' | grep -E '^[[:space:]]*([-*][[:space:]]*)?#[0-9]+([[:space:]]*[,;][[:space:]]*#[0-9]+)*[[:space:]]*$' | grep -oE '#[0-9]+' | sort -u); do
    [ "$(gh issue view "${r#\#}" -R "$REPO" --json state --jq .state 2>/dev/null </dev/null)" = OPEN ] && out="$out $r"
  done
  echo "${out# }"
}

stage_claim(){
  local n="$1" wt body; wt="$(wt_of "$n")"
  local err
  err="$(gh issue view "$n" -R "$REPO" --json number,title,body,labels,comments 2>&1 >"$STATE/issues/$n.json")" || { tset "$n" reason "gh issue view failed: $(printf '%s' "$err" | tail -n 3 | tr '\n' ' ')"; return 1; }
  tset "$n" status active
  tset "$n" title "$(jq -r .title "$STATE/issues/$n.json")"
  body="$(jq -r .body "$STATE/issues/$n.json")"
  if jq -e '[.labels[].name]|index("risk:high")' "$STATE/issues/$n.json" >/dev/null 2>&1 || echo "$body" | grep -iqE '^\**risk\**:? *\**high'; then tset "$n" risk high; else tset "$n" risk normal; fi
  # UI = the `ui` label or screens named under "## Design"; paths in the text do not count
  if jq -e '[.labels[].name]|index("ui")' "$STATE/issues/$n.json" >/dev/null 2>&1 || [ -n "$(echo "$body" | design_screens)" ]; then tset "$n" ui 1; else tset "$n" ui 0; fi
  local bl; bl="$(open_blockers "$body")"
  [ -z "$bl" ] || { tset "$n" reason "blocked by open $bl"; return 36; }
  if [ "$(printf '%s\n' "$body" | ac_count)" -eq 0 ] && [ "$AUTO_ANSWER" = 1 ] && ! has_label "$n" no-auto && [ "$(cat "$STATE/briefs/$n.retriage" 2>/dev/null || echo 0)" -lt 2 ]; then
    echo $(( $(cat "$STATE/briefs/$n.retriage" 2>/dev/null || echo 0) + 1 )) >"$STATE/briefs/$n.retriage"
    cmd_changes "$n" <<<"This issue has no numbered acceptance criteria (AC1, AC2, ...). Rewrite it as a full brief." >/dev/null
    tset "$n" status retriaged; tset "$n" reason ""; log "#$n has no acceptance criteria: back to needs-triage"
    return 38
  fi
  [ "$(printf '%s\n' "$body" | ac_count)" -gt 0 ] || { tset "$n" reason "brief has no numbered acceptance criteria (AC1, AC2...) under ## Acceptance criteria: add them to the issue, then remove agent:stuck"; return 37; }
  gh issue edit "$n" -R "$REPO" --add-label agent:working --remove-label ready-for-agent >/dev/null 2>&1
  gh issue comment "$n" -R "$REPO" --body "🤖 factory: picked up (risk: $(tget "$n" risk))" >/dev/null 2>&1
  err="$(git -C "$ROOT" fetch -q origin main 2>&1)" || { tset "$n" reason "git fetch origin main failed: $(printf '%s' "$err" | tail -n 3 | tr '\n' ' ')"; return 1; }
  if [ ! -d "$wt" ]; then
    mkdir -p "$WT_BASE"
    err="$(git -C "$ROOT" worktree add -q -B "agent/$n" "$wt" origin/main 2>&1)" || { tset "$n" reason "git worktree add $wt failed: $(printf '%s' "$err" | tail -n 3 | tr '\n' ' ')"; return 1; }
  fi
  proj_install "$wt" >"$STATE/logs/install-$n.log" 2>&1 || {
    tset "$n" reason "the install command failed in the worktree ($STATE/logs/install-$n.log): $(tail -n 3 "$STATE/logs/install-$n.log" | tr '\n' ' ')"; return 1; }
}

# refresh_base <n>: bring the ticket branch onto current origin/main. 0 = already current, 2 = rebased, 1 = conflict (reason set, rebase aborted)
refresh_base(){
  local n="$1" wt files; wt="$(wt_of "$n")"
  git -C "$ROOT" fetch -q origin main 2>/dev/null
  git -C "$wt" rev-parse -q --verify origin/main >/dev/null 2>&1 || return 0   # no worktree or no base to compare
  git -C "$wt" merge-base --is-ancestor origin/main HEAD 2>/dev/null && return 0
  if git -C "$wt" rebase -q --autostash origin/main >/dev/null 2>&1; then return 2; fi
  files="$(git -C "$wt" diff --name-only --diff-filter=U 2>/dev/null | head -n 8 | tr '\n' ' ')"
  git -C "$wt" rebase --abort >/dev/null 2>&1
  tset "$n" reason "branch conflicts with origin/main: $files"; return 1
}

