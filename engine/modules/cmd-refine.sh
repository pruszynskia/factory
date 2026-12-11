# factory module: command: refine. Sourced by factory.sh, never run on its own.
refine_one(){
  local n="$1" out="$STATE/briefs/$1.md" sid rc res prompt body qs failed=0
  rm -f "$out" "$STATE/briefs/$1.split.md"; sid="$(newid)"
  prompt="You are the Refiner for issue #$n.${NL}Read, in order: $PROJECT_REFINE_DOCS. Then 'gh issue view $n --json title,body,comments,labels' and any issues it mentions.${NL}Rewrite the issue as a full brief following ISSUE-BRIEF-TEMPLATE.md and save it to .factory/briefs/$n.md.${NL}Rules: facts come from the repo docs; anything you inferred goes under Assumptions; only real owner decisions go under 'Open questions'. Every open question must end with a line 'Proposal: <your recommended answer>' so the owner can reply just 'ok' to accept all proposals. Acceptance criteria are testable and numbered AC1, AC2, ... (each becomes a test name). 'Good looks like' and 'Bad looks like' must be concrete and use $PROJECT_RULES_WORDS where relevant. Set 'Risk: high' if it touches $PROJECT_RISK_WORDS. If it is too big for one session (more than about 8 acceptance criteria or more than 3 features), propose a split under Open questions, and also write .factory/briefs/$n.split.md: one line per slice, including the first, as '- <id> <title> :: <one-line scope>' (id = short slug without spaces, 2 to 6 slices). Once the owner has accepted a split (see the comments), write .factory/briefs/$n.split.md again, write NO brief, and end with RESULT: SPLIT. Never list a slice of this issue under Out. Under 'Out (not in this ticket)' write a bullet list; each bullet ends with #N (an existing issue, check 'gh issue list'), (v1.1), (backlog) or (new: <title without parentheses>), at most 3 (new:), or write 'none'. Comments by the owner on the issue are instructions: apply them; an owner answer of just 'ok' means every Proposal is accepted. Fill '## Design' with the screen numbers from $PROJECT_DESIGN_INDEX that this ticket builds (read $PROJECT_DESIGN_INDEX), or 'none' for non-UI work. For every comparison, threshold, ordering or tie in scope, write an AC that names the operator and the boundary (e.g. 'equal timestamps keep the stored state (<=)'); never leave it for the builder to guess. Do not browse the web.${NL}Your final message must end with exactly one line: RESULT: READY (no open questions) or RESULT: QUESTIONS (or RESULT: SPLIT, only as described above)."
  AGENT_ROLE=refine run_agent "$ROOT" "$sid" "$MODEL_IMPL" 1200 "$ALLOW_REFINE" "$prompt"; rc=$?
  record_run "$n" refine
  if limit_hit "$LAST_OUT"; then pause_for_limit "$n" refine; return 20; fi
  res="$(jq -r '.result // ""' "$LAST_OUT" 2>/dev/null)"
  local handled=0
  if [ "$AUTO_ANSWER" = 1 ] && echo "$res" | grep -q 'RESULT: QUESTIONS' && [ -s "$out" ] && ! has_label "$n" no-auto; then
    if [ -s "$STATE/briefs/$n.split.md" ] && create_split_children "$n"; then   # a valid split proposal is accepted: its children are filed
      accepted "$n" "split" "$(grep -E '^- ' "$STATE/briefs/$n.split.md")"; handled=1
    elif questions_all_proposed <"$out"; then
      auto_answer "$n" "$sid" "$out"; rc=$?
      [ $rc -eq 20 ] && return 20
      [ $rc -eq 0 ] && res="RESULT: READY"
    fi
  fi
  if [ "$handled" = 1 ]; then :
  elif echo "$res" | grep -q 'RESULT: SPLIT'; then
    create_split_children "$n" || failed=1
  elif [ -s "$out" ] && echo "$res" | grep -q 'RESULT: READY' && { refine_tags "$n" "$sid" "$out"; rc=$?; [ $rc -eq 20 ] && return 20; [ $rc -eq 0 ]; }; then
    body="$(gh issue view "$n" -R "$REPO" --json body --jq .body)"
    echo "$body" | grep -q '^## Acceptance criteria' || gh issue comment "$n" -R "$REPO" --body "🤖 factory: original issue text:${NL}${NL}$body" >/dev/null
    gh issue edit "$n" -R "$REPO" --body-file "$out" --add-label brief-ready >/dev/null
    [ -z "$(design_screens <"$out")" ] || gh issue edit "$n" -R "$REPO" --add-label ui >/dev/null 2>&1   # separate call: a missing label must not lose the brief
    local auto=0 tag="BRIEF READY"
    if [ "$AUTO_APPROVE" = 1 ] && ! gh issue view "$n" -R "$REPO" --json labels --jq '.labels[].name' | grep -qx no-auto && brief_ok <"$out"; then auto=1; tag="BRIEF READY (auto-approved)"; fi
    local sec; sec(){ awk -v h="## $1" '/^## /{f=index($0,h)==1;next} f&&NF' "$out" | grep -v '^Risk:' | cut -c1-110 | head -n "${2:-12}"; }
    local msg foot="${NL}${NL}Full brief: issue #$n on GitHub. Reply to this message to request changes."
    msg="📝 $tag #$n: $(gh issue view "$n" -R "$REPO" --json title --jq .title)${NL}${NL}🎯 Goal${NL}$(sec Goal 2)${NL}${NL}📦 Scope${NL}$(sec Scope 4)${NL}${NL}✅ Acceptance criteria${NL}$(sec 'Acceptance criteria' 5)${NL}${NL}⚠️ $(grep -m1 '^Risk:' "$out")${NL}${NL}🤔 Assumptions${NL}$(sec Assumptions 2)"
    # chat brief capped at 1000 chars incl. footer
    [ ${#msg} -gt $((1000-${#foot})) ] && msg="${msg:0:$((1000-${#foot}-1))}…"
    if [ "$auto" = 1 ]; then cmd_approve "$n" >/dev/null; digest_note approved "#$n auto-approved: $(gh issue view "$n" -R "$REPO" --json title --jq .title 2>/dev/null)" "$n"
    else notify --buttons "[[\"✅ Approve\",\"approve:$n\"],[\"✏️ Needs changes\",\"changes:$n\"],$(issue_btn "$n")]" "$msg$foot"; fi
  elif [ -s "$out" ] && echo "$res" | grep -q 'RESULT: QUESTIONS'; then
    qs="$(sed -n '/^## Open questions/,/^## /p' "$out" | head -n 40)"
    gh issue comment "$n" -R "$REPO" --body "🤖 factory: questions before this can be built:${NL}${NL}$qs" >/dev/null
    gh issue edit "$n" -R "$REPO" --add-label needs-info >/dev/null
    notify --buttons "[[\"👍 Accept all proposals\",\"ok:$n\"],[\"✍️ Answer myself\",\"answer:$n\"],$(issue_btn "$n")]" "❓ QUESTIONS #$n${NL}$qs${NL}Tap Accept all proposals, or reply to this message with your answers."
  else
    failed=1
  fi
  if [ "$failed" = 1 ]; then
    local fails; fails=$(( $(cat "$STATE/briefs/$n.fails" 2>/dev/null || echo 0) + 1 )); echo "$fails" >"$STATE/briefs/$n.fails"
    log "refine #$n produced no usable brief (rc=$rc, attempt $fails)"
    [ "$fails" -eq "$REFINE_TRIES" ] && notify "⚠️ Refine #$n failed $fails times, skipped until you answer or request changes on it."
    return 0
  fi
  rm -f "$STATE/briefs/$n.fails"
}

cmd_refine(){
  local max=8
  while [ $# -gt 0 ]; do case "$1" in --max) max="$2"; shift;; esac; shift; done
  acquire_lock || { log "already running"; return 0; }
  trap release_lock EXIT
  paused_now && return 0
  load_auth || return 1
  refine_pending "$max"
}

refine_pending(){
  local max="$1" n cnt=0
  for n in $(gh issue list -R "$REPO" --state open --label needs-triage --author "@me" --limit 100 --json number,labels \
      --jq '[.[]|select(([.labels[].name]|any(.=="brief-ready" or .=="needs-info" or .=="ready-for-human"))|not)|.number]|sort|.[]'); do
    [ "$cnt" -ge "$max" ] && break
    [ "$(cat "$STATE/briefs/$n.fails" 2>/dev/null || echo 0)" -ge "$REFINE_TRIES" ] && continue
    quota_gate || return 20
    refine_one "$n"; [ $? -eq 20 ] && return 20
    cnt=$((cnt+1))
  done
  REFINE_LAST=$cnt; REFINED_N=$((REFINED_N+cnt))
}

