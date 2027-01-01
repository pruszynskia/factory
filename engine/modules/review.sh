# factory module: review loop and PR table. Sourced by factory.sh, never run on its own.
# ---- review loop: one full review, then up to REVIEW_FIX_ROUNDS rounds of fix + re-review (a fresh session that sees only the fix)
review_spent(){ jq -s --arg n "$1" '[.[]|select(.ticket==$n and (.stage=="review" or .stage=="rereview"))|.est_cost_usd]|add // 0' "$STATE/runs.jsonl" 2>/dev/null || echo 0; }

# A blocking item must name its kind, the place and a failing scenario with its fix. Anything less is a note (review_normalize).
REVIEW_ITEM_RE='^\[(ac|test|sec|privacy|rule)\] \S+:[0-9]+(-[0-9]+)?: \S.*(→|->) *\S'
REVIEW_FORMAT='Write the verdict to .review.json as {"blocking":["..."],"notes":["..."]}. Each blocking item is one string in exactly this form: "[kind] path:line: failing scenario → fix". kind is one of: ac (an acceptance criterion is not met), test (a test is missing, or would still pass with the feature broken), sec, privacy, rule (a product rule in CLAUDE.md). The failing scenario is concrete: the input or the steps, and the wrong result. An item for which you cannot state a failing scenario is not blocking: put it in notes. Everything else (naming, style, ideas) is a note. An empty blocking list means approve.'
review_malformed(){ jq -r --arg re "$REVIEW_ITEM_RE" '.blocking[]|select((type=="string" and test($re))|not)|tostring' "$1" 2>/dev/null; }
review_normalize(){
  jq --arg re "$REVIEW_ITEM_RE" '(.blocking|map(select(type=="string" and test($re)))) as $ok
    |{blocking:$ok, notes:((.notes // [])+((.blocking-$ok)|map("(not blocking: no kind, path:line or failing scenario) "+tostring)))}' "$1" >"$1.tmp" && mv "$1.tmp" "$1"
}

# A bug-fix ticket must come with a regression test that fails without the fix, so the bug cannot quietly return ("shift left").
is_bug(){ jq -e '[.labels[]?.name]|index("bug")' "$STATE/issues/$1.json" >/dev/null 2>&1; }
bug_block(){
  is_bug "$1" || return 0
  printf '%s' "${NL}${NL}This is a bug fix. Blocking (kind test) unless the diff adds or changes a test that fails without the fix, placed at the earliest level that could have caught the bug (unit before integration before end-to-end). A test that only runs the fixed path and would also pass on the old code does not count. If the same mistake is visibly repeated elsewhere in the changed files, name each place as a note."
}

# diff stat, commits and the AC lines, so the reviewer does not have to hunt for them
ac_lines(){ jq -r '.body // ""' "$STATE/issues/$1.json" 2>/dev/null | grep -E '^[[:space:]]*([-*]|[0-9]+[.)]) *\**AC[0-9]+' || echo "(none found: read the issue)"; }
review_manifest(){
  local n="$1" wt="$2"
  echo "Diff stat (git diff origin/main...HEAD):"; git -C "$wt" diff --stat origin/main...HEAD | tail -n 40
  echo; echo "Commits:"; git -C "$wt" log --oneline origin/main..HEAD
  echo; echo "Acceptance criteria from the issue:"; ac_lines "$n"
}
# what the deterministic gates already proved, so the reviewer spends nothing on it
gate_summary(){
  local n="$1" f steps=""
  f="$(ls -t "$STATE"/logs/checks-"$n"-*.log 2>/dev/null | head -n 1)"
  [ -z "$f" ] || steps="$(grep -E '^(== |FLAKY|SKIP)' "$f" | sed 's/^== //' | tr '\n' ';' | sed 's/;$//; s/;/; /g')"
  echo "Gate results: the deterministic gates already ran on this branch and passed${steps:+ ($steps)}."
  echo "Do not run $PROJECT_NO_RUN_WORDS, and do not re-check what a gate covers (formatting, types, lint, tests passing, AC ids in test titles). Your only commands are git and gh, for reading. Judge what a gate cannot: whether the code does what the criteria say, and whether each test would fail if the feature broke."
}
# risk_checklist <wt>: the sections of config/review-checklist.md whose paths the diff touches; all of them when none matches (the risk came from the brief)
risk_checklist(){
  local wt="$1" f="$CONF/review-checklist.md" changed out="" all="" sec="" keep=0 line g p gs
  [ -f "$f" ] || return 0
  changed="$(git -C "$wt" diff --name-only origin/main...HEAD 2>/dev/null)"
  while IFS= read -r line; do
    case "$line" in
      '## '*) sec="$line"; keep=0; all="$all$NL$line";;
      'paths: '*)
        [ -n "$sec" ] || continue
        IFS=' ' read -ra gs <<<"${line#paths: }"
        for g in ${gs[@]+"${gs[@]}"}; do while IFS= read -r p; do case "$p" in $g) keep=1;; esac; done <<<"$changed"; done
        [ $keep -eq 1 ] && out="$out$NL$sec";;
      '') ;;
      *) [ -n "$sec" ] || continue; all="$all$NL$line"; [ $keep -eq 1 ] && out="$out$NL$line";;
    esac
  done <"$f"
  printf '%s\n' "${out:-$all}"
}

# review_base <n> <wt>: the commit the fix started from. fix_base (run_fixer, after its rebase) while it is still an ancestor;
# after a later rebase, or for commits made outside a fix round (Rescuer), the same commit found by counting branch commits. Empty = no new commits.
review_base(){
  local n="$1" wt="$2" c k was
  c="$(tget "$n" fix_base)"
  if [ -n "$c" ] && git -C "$wt" merge-base --is-ancestor "$c" HEAD 2>/dev/null; then
    [ "$(git -C "$wt" rev-parse HEAD)" = "$c" ] || echo "$c"
    return 0
  fi
  was="$(tget "$n" reviewed_ahead)"
  if [ -z "$was" ]; then   # a ticket reviewed before commit counts were kept
    c="$(tget "$n" reviewed_sha)"
    [ -n "$c" ] && git -C "$wt" merge-base --is-ancestor "$c" HEAD 2>/dev/null && [ "$(git -C "$wt" rev-parse HEAD)" != "$c" ] && echo "$c"
    return 0
  fi
  k=$(( $(git -C "$wt" rev-list --count origin/main..HEAD 2>/dev/null || echo 0) - was ))
  [ "$k" -gt 0 ] && git -C "$wt" rev-parse "HEAD~$k" 2>/dev/null
  return 0
}

review_prompt(){
  local n="$1" wt="$2" lines="$3" p
  p="Review this branch for issue #$n (gh issue view $n). Do not edit code."
  [ "$lines" -gt "$REVIEW_AGENT_LINES" ] || p="$p Do not use sub-agents."
  p="$p${NL}$(review_manifest "$n" "$wt")${NL}${NL}$(gate_summary "$n")${NL}${NL}Check: (1) every acceptance criterion AC* is implemented AND a test really proves it (would the test fail if the guarded line broke?), (2) none of the 'bad looks like' items occur, (3) $PROJECT_GUIDE_DOCS, and $PROJECT_RULES_WORDS. Read the diff with git diff origin/main...HEAD and open changed files only as needed."
  [ "$(tget "$n" risk)" != high ] || p="$p${NL}${NL}This ticket is risk:high. Walk this checklist against the diff, line by line. A check that fails is a blocking item of the kind in brackets; a check the diff does not touch needs no comment.$(risk_checklist "$wt")"
  p="$p$(bug_block "$n")${NL}${NL}$(standards_block review "$wt" "$(tget "$n" risk)")"
  printf '%s' "$p${NL}${NL}$REVIEW_FORMAT"
}
rereview_prompt(){
  local n="$1" wt="$2" base="$3" reply="(the fixer wrote no reply)" prev
  prev="$(tget "$n" review_open | jq -r 'to_entries|map("\(.key+1). \(.value)")|join("\n")' 2>/dev/null)"
  [ -n "$prev" ] || prev="(none: the last review approved the branch; the commits below were added after it)"
  [ ! -s "$wt/.review-reply.md" ] || reply="$(head -c 6000 "$wt/.review-reply.md")"
  printf '%s' "You are re-reviewing a fix for issue #$n. You have not seen this branch before and you do not need the rest of it: everything you judge is below. Do not use sub-agents. Do not edit code.${NL}${NL}Previous blocking findings (each must now be fixed, or validly disputed):${NL}$prev${NL}${NL}The fixer's reply (.review-reply.md). These are claims, not facts: open the code and check each one.${NL}$reply${NL}${NL}"
  if [ -n "$base" ]; then printf '%s' "The fix: git log --oneline $base..HEAD, and read it with git diff $base..HEAD.${NL}$(git -C "$wt" diff --stat "$base"..HEAD | tail -n 30)"
  else printf '%s' "The fixer made no commits: only its reply can clear a finding."; fi
  printf '%s' "${NL}${NL}Acceptance criteria from the issue:${NL}$(ac_lines "$n")${NL}${NL}$(gate_summary "$n")${NL}${NL}Judge two things. (1) Each previous finding: is it fixed? Open the changed code and its test; a fix that only silences the symptom, or a test that would still pass with the bug, leaves the finding open. A disputed finding is cleared only when the evidence holds up when you open it; otherwise it stays, in the same words. (2) The fix diff itself: any NEW problem it introduces of kind ac, test, sec, privacy or rule is blocking, exactly as in a first review. A fix that leaks $PROJECT_PRIVATE_WORDS into a log, drops or weakens a test, or breaks another criterion is a blocking item, never a note. Do not review code outside the fix diff except to verify (1); other observations are notes.${NL}${NL}$REVIEW_FORMAT"
}

# review_session <n> <wt> <stage: review|rereview> <model> <prompt> <allowed>: leaves a normalized verdict in $wt/.review.json.
# 0 = verdict, 20 = paused, 60 = no verdict, 61 = unreadable verdict. One nudge for an unreadable file, one for malformed items; both without a browser.
review_session(){
  local n="$1" wt="$2" stage="$3" model="$4" prompt="$5" allow="$6" sid resume="" rc bad nudged=""
  sid="$(newid)"; rm -f "$wt/.review.json"
  while :; do
    if [ "$stage" = review ] && [ -z "$resume" ]; then AGENT_ROLE=review run_agent_ui "$n" review "$wt" "$sid" "$model" "$REVIEW_TIMEOUT" "$allow" "$prompt"
    else AGENT_ROLE="$stage" run_agent "$wt" "$sid" "$model" "$REVIEW_TIMEOUT" "$allow" "$prompt" "$resume"; fi; rc=$?
    record_run "$n" "$stage"
    if limit_hit "$LAST_OUT"; then pause_for_limit "$n" "$stage"; return 20; fi
    if [ $rc -ne 0 ] && [ -z "$resume" ] && [ "$model" != "$MODEL_REVIEW" ]; then log "model $model failed, falling back to $MODEL_REVIEW"; model="$MODEL_REVIEW"; sid="$(newid)"; continue; fi
    [ $rc -eq 0 ] || { tset "$n" reason "$stage produced no verdict (rc=$rc)"; return 60; }
    if ! jq -e '(.blocking|type=="array") and ((.notes // [])|type=="array")' "$wt/.review.json" >/dev/null 2>&1; then
      case "$nudged" in *json*) tset "$n" reason "$stage verdict unreadable"; return 61;; esac
      nudged="$nudged json"; resume=1
      prompt="You did not write a readable .review.json. $REVIEW_FORMAT Write it now and nothing else."; continue
    fi
    bad="$(review_malformed "$wt/.review.json")"
    case "$nudged" in *fmt*) bad="";; esac
    if [ -n "$bad" ]; then
      nudged="$nudged fmt"; resume=1
      prompt="These blocking items are not in the required form:${NL}$bad${NL}${NL}$REVIEW_FORMAT Rewrite .review.json: give each of them a kind, path:line and a failing scenario → fix, or move it to notes. Items left in another form will be treated as notes."; continue
    fi
    bad="$(review_malformed "$wt/.review.json" | grep -c .)"
    [ "$bad" = 0 ] || log "#$n $stage: $bad blocking item(s) without kind, path:line or scenario moved to notes"
    review_normalize "$wt/.review.json" || { tset "$n" reason "$stage verdict unreadable"; return 61; }
    return 0
  done
}

# State on the ticket: review_open (JSON list of the blocking items waiting for a fix), review_prev (how many the verdict before had),
# review_round (fix rounds started), review_fixing (fix = the fixer is due or was interrupted, checks = it finished and the checks are due),
# review_recheck (the fix round finished: re-review),
# reviewed_sha / reviewed_ahead (HEAD and its commit count at the last verdict), fix_base (run_fixer).
stage_review(){
  local n="$1" wt model rc spent lines allow open b prev round ahead was stage base; wt="$(wt_of "$n")"
  model="$MODEL_REVIEW"; [ "$(tget "$n" risk)" = high ] && model="$MODEL_REVIEW_HIGH"
  while :; do
    spent="$(review_spent "$n")"
    if awk -v s="$spent" -v c="$REVIEW_BUDGET_USD" 'BEGIN{exit !(s>=c)}'; then tset "$n" reason "review budget spent (\$$spent of \$$REVIEW_BUDGET_USD)"; return 63; fi
    open="$(tget "$n" review_open)"; [ -n "$open" ] || open='[]'
    round="$(tget "$n" review_round)"; round="${round:-0}"
    ahead="$(git -C "$wt" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)"
    was="$(tget "$n" reviewed_ahead)"; was="${was:-0}"
    if [ -z "$(tget "$n" review_fixing)" ] && { [ -z "$(tget "$n" reviewed_sha)" ] || [ "$(tget "$n" review_recheck)" = 1 ] || [ "$ahead" -gt "$was" ]; }; then
      # a verdict is due: the first review, or a re-review of a finished fix round or of commits added since the last verdict (Rescuer)
      if [ -z "$(tget "$n" reviewed_sha)" ]; then
        stage=review; allow="$ALLOW_REVIEW"
        lines="$(git -C "$wt" diff --numstat origin/main...HEAD | awk '{s+=$1+$2}END{print s+0}')"
        [ "$lines" -gt "$REVIEW_AGENT_LINES" ] && allow="$allow,Agent,Task"
        review_session "$n" "$wt" review "$model" "$(review_prompt "$n" "$wt" "$lines")" "$allow"; rc=$?
      else
        stage=rereview; base="$(review_base "$n" "$wt")"
        review_session "$n" "$wt" rereview "$model" "$(rereview_prompt "$n" "$wt" "$base")" "$ALLOW_REVIEW"; rc=$?
      fi
      [ $rc -eq 0 ] || return $rc
      tset "$n" review_prev "$(printf '%s' "$open" | jq 'length')"
      open="$(jq -c '.blocking' "$wt/.review.json")"
      tset "$n" review_open "$open"; tset "$n" review_recheck ""; tset "$n" fix_base ""
      tset "$n" reviewed_sha "$(git -C "$wt" rev-parse HEAD)"; tset "$n" reviewed_ahead "$ahead"
      rm -f "$wt/.review-reply.md"
      tset "$n" review_notes "$(jq -r '(.notes // [])|map("- "+.)|join("\n")' "$wt/.review.json" 2>/dev/null)"
      pr_review "$n" "$stage" "$round"; pr_flush "$n"
      log "#$n $stage: $(printf '%s' "$open" | jq 'length') blocking"
    fi
    b="$(printf '%s' "$open" | jq 'length')"
    if [ "$b" = 0 ]; then
      tset "$n" review_round ""; tset "$n" review_prev ""; tset "$n" review_open ""
      return 0
    fi
    if [ -z "$(tget "$n" review_fixing)" ]; then
      prev="$(tget "$n" review_prev)"
      if [ "$round" -ge "$REVIEW_FIX_ROUNDS" ]; then tset "$n" reason "review still blocking after $round fix round(s): $(printf '%s' "$open" | jq -r 'join("; ")' | head -c 300)"; return 62; fi
      # a second round only pays when the first one made progress
      if [ "$round" -ge 1 ] && [ "$b" -ge "${prev:-0}" ]; then tset "$n" reason "review not converging (${prev:-0} blocking before the fix, $b after): $(printf '%s' "$open" | jq -r 'join("; ")' | head -c 300)"; return 62; fi
      round=$((round+1)); tset "$n" review_round "$round"; tset "$n" review_fixing fix
    fi
    if [ "$(tget "$n" review_fixing)" = fix ]; then
      run_fixer "$n" "An independent review found the blocking problems below. For each one, either fix it (keep the tests meaningful) and commit, or, when you are sure the reviewer is wrong, dispute it in .review-reply.md: quote the item, then give the evidence (path:line, or the test that proves the behaviour). A dispute without evidence is ignored. Do not commit .review-reply.md. A fresh reviewer will check every fix and every dispute, and will read your fix diff for new problems, so do not trade one problem for another.${NL}$(printf '%s' "$open" | jq -r 'to_entries|map("\(.key+1). \(.value)")|join("\n")')"; rc=$?
      [ $rc -eq 0 ] || return $rc
      tset "$n" review_fixing checks
    fi
    stage_checks "$n"; rc=$?
    [ $rc -eq 0 ] || return $rc
    tset "$n" review_fixing ""; tset "$n" review_recheck 1
  done
}

# AC id -> test files this branch changed that mention it, for the PR body
ac_table(){
  local n="$1" wt="$2" ids id files changed
  ids="$(jq -r '.body // ""' "$STATE/issues/$n.json" 2>/dev/null | grep -oE '\bAC[0-9]+\b' | sort -u -V)"
  changed="$(ac_test_candidates "$(git -C "$wt" diff --name-only origin/main...HEAD 2>/dev/null)")"
  echo "## AC to tests"; echo; echo "| AC | Tests |"; echo "|---|---|"
  for id in $ids; do
    files="$(cd "$wt" && ac_test_files "$id" "$changed" | tr '\n' ' ' | sed 's/ *$//')"
    echo "| $id | ${files:-none} |"
  done
}

