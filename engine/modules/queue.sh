# factory module: briefs, approvals, ready queue, report. Sourced by factory.sh, never run on its own.
ac_count(){ awk '/^## /{f=($0 ~ /^## Acceptance criteria/);next} f' | grep -oE '^([-*]|[0-9]+[.)]) *\**AC[0-9]+' | sed -E 's/.*(AC[0-9]+)/\1/' | sort -u | wc -l | tr -d ' '; }
brief_ok(){
  local text ac q; text="$(cat)"
  ac="$(printf '%s\n' "$text" | ac_count)"
  [ "$ac" -ge 1 ] && [ "$ac" -le 8 ] || return 1
  q="$(printf '%s\n' "$text" | open_questions | head -n 1)"
  [ -z "$q" ]
}

# approve one brief if it passes brief_ok; the issue label no-auto opts it out
has_label(){ gh issue view "$1" -R "$REPO" --json labels --jq '.labels[].name' 2>/dev/null </dev/null | grep -qx "$2"; }
# the questions left under "## Open questions" (empty when none)
open_questions(){ awk '/^## /{f=($0 ~ /^## Open questions/);next} f' | grep -v '^[[:space:]]*$' | grep -viE '^[-*]? *\(?(none|n/a|no open questions|-)[.)]?$'; }
# every open question carries a "Proposal:" line, and there is at least one question
questions_all_proposed(){
  open_questions | awk '
    function close_q(){ if (q && !p) bad=1 }
    /^[[:space:]]*([-*]|[0-9]+[.)])[[:space:]]+/ && !/[Pp]roposal:/ { close_q(); q=1; p=0; n++; next }
    /[Pp]roposal:/ { p=1; next }
    { }
    END { close_q(); exit (n>0 && !bad) ? 0 : 1 }'
}
# what the factory decided for the owner, for the daily digest (step 9) and the issue itself
accepted(){   # <issue> <kind> <text>
  jq -nc --arg t "$(now)" --arg n "$1" --arg k "$2" --arg x "$3" '{ts:($t|tonumber),issue:$n,kind:$k,text:$x}' >>"$STATE/accepted.jsonl"
  gh issue comment "$1" -R "$REPO" --body "🤖 factory: auto-accepted ($2):${NL}${NL}$3" >/dev/null 2>&1
}
# auto_answer <n> <sid> <brief>: the Refiner's own proposals become the owner's answers. Same session, so it knows what it proposed.
# 0 = brief is READY with no open questions, 1 = not (the questions go to the owner as before), 20 = quota pause
auto_answer(){
  local n="$1" sid="$2" out="$3" rc res qs
  qs="$(open_questions <"$out")"
  AGENT_ROLE=refine run_agent "$ROOT" "$sid" "$MODEL_IMPL" 1200 "$ALLOW_REFINE" "The owner accepts every Proposal under 'Open questions' of .factory/briefs/$n.md. Edit that file: add a section '## Assumptions (auto-accepted)' that lists each question with the accepted proposal ('Q: ... -> accepted: ...'); replace the content of '## Open questions' with 'none'; change Goal, Scope and the acceptance criteria wherever an accepted answer changes them. Ask nothing more and write no split file. Keep every other rule for briefs. End with exactly one line: RESULT: READY." 1; rc=$?
  record_run "$n" refine
  if limit_hit "$LAST_OUT"; then pause_for_limit "$n" refine; return 20; fi
  res="$(jq -r '.result // ""' "$LAST_OUT" 2>/dev/null)"
  [ $rc -eq 0 ] && [ -s "$out" ] && echo "$res" | grep -q 'RESULT: READY' && [ -z "$(open_questions <"$out")" ] || return 1
  [ "$(ac_count <"$out")" -le 8 ] || return 1   # an accepted split proposal is not an answer: a brief over 8 ACs goes back to the owner, never to build
  accepted "$n" "Refiner proposals" "$qs"
  return 0
}

auto_approve(){
  local n="$1" body ac
  body="$(gh issue view "$n" -R "$REPO" --json body --jq .body 2>/dev/null)" || return 1
  if ! printf '%s\n' "$body" | brief_ok; then
    ac="$(printf '%s\n' "$body" | ac_count)"
    if [ "$AUTO_ANSWER" = 1 ] && [ "$ac" -gt 8 ] && [ ! -f "$STATE/briefs/$n.autosplit" ] && ! has_label "$n" no-auto; then
      touch "$STATE/briefs/$n.autosplit"
      cmd_changes "$n" <<<"This brief has $ac acceptance criteria; one session builds at most 8. Split it: propose slices in .factory/briefs/$n.split.md (2 to 6)." >/dev/null
      digest_note split "#$n has $ac acceptance criteria: sent back to the Refiner to be split" "$n"
    fi
    return 1
  fi
  cmd_approve "$n" >/dev/null && digest_note approved "#$n auto-approved: $(gh issue view "$n" -R "$REPO" --json title --jq .title 2>/dev/null)" "$n"
}
approve_ready(){
  [ "$AUTO_APPROVE" = 1 ] || return 0
  local n
  for n in $(gh issue list -R "$REPO" --state open --label brief-ready --author "@me" --limit 100 --json number,labels \
      --jq '[.[]|select(([.labels[].name]|any(.=="no-auto" or startswith("agent:")))|not)|.number]|sort|.[]'); do
    auto_approve "$n"
  done
}

waiting_on_you(){
  local l c
  for l in "issue|brief-ready|briefs to approve" "issue|needs-info|questions to answer" "issue|agent:stuck|stuck tickets" "pr|needs-human-review|PRs to review"; do
    IFS='|' read -r kind label what <<<"$l"
    c="$(gh "$kind" list -R "$REPO" --state open --label "$label" --json number --jq 'map("#\(.number)")|join(" ")' 2>/dev/null)"
    [ -n "$c" ] && echo "⏳ $what: $c$([ "$label" = needs-human-review ] && echo " (run /ship in its worktree first)")"
  done
  unreleased_line
  if [ -z "$(next_ticket)" ]; then echo "Nothing approved left to build."; fi
}

# approved, unclaimed issues of yours, lowest number first: "number<TAB>open blockers<TAB>title". Run and queue both read this.
ready_issues(){
  local n b t
  gh issue list -R "$REPO" --state open --label ready-for-agent --author "@me" --limit 100 --json number,title,labels \
      --jq '[.[]|select(([.labels[].name]|any(startswith("agent:")))|not)]|sort_by(.number)|.[]|"\(.number)\t\(.title|sub(" \\(agent\\)";"")|.[0:60])"' |
  while IFS=$'\t' read -r n t; do
    b="$(gh api "repos/$REPO/issues/$n" --jq '.issue_dependencies_summary.blocked_by // 0' 2>/dev/null </dev/null || echo 0)"
    # also the "## Blocked by" refs written in the brief
    b=$(( b + $(open_blockers "$(gh issue view "$n" -R "$REPO" --json body --jq '.body // empty' 2>/dev/null </dev/null)" | wc -w) ))
    printf '%s\t%s\t%s\n' "$n" "$b" "$t"
  done
}
next_ticket(){ ready_issues | awk -F'\t' '$2==0{print $1; exit}'; }

denied_tools(){   # tools the sandbox denied to this ticket's sessions during this run
  local d; d="$(jq -rs --arg n "$1" --argjson t "${RUN_T0:-0}" '[.[]|select(.ticket==$n and .ts>=$t)|.denied[]?]|unique|join(", ")' "$STATE/runs.jsonl" 2>/dev/null)"
  [ -z "$d" ] || printf ' [denied tools: %s]' "$d"
}
write_report(){   # tickets still open, plus ones finished during this run; nothing at all if neither
  local f="$STATE/reports/$(date +%F).md" t n lines=""
  for t in "$STATE"/tickets/[0-9]*.json; do [ -f "$t" ] || continue; n="$(basename "$t" .json)"
    case "$(tget "$n" status)" in done|abandoned) [ "$(stat -f %m "$t")" -ge "${RUN_T0:-0}" ] || continue;; esac
    lines="$lines- #$n $(tget "$n" title): $(tget "$n" status)${NL}  PR: $(tget "$n" pr) risk: $(tget "$n" risk) $(tget "$n" reason) $(tget "$n" ui_warn)$(denied_tools "$n")${NL}"; done
  [ -n "$lines" ] || return 0
  printf '# Factory report %s\n\n%s' "$(date '+%F %H:%M')" "$lines" >>"$f"
}

