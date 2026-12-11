# factory module: issue upkeep: splits, Out tags, drift audit. Sourced by factory.sh, never run on its own.
# ---- keeping issues in step with what shipped: umbrellas for splits, tagged Out lists, drift audit
# ensure_issue <marker> <title> <body> <labels,csv>: prints "<number> new|old". Looks for <!-- factory:<marker> --> in any issue, any state.
# Fails closed: if the list call fails nothing is created (the list API is read, not search, so it is not stale).
ensure_issue(){
  local marker="$1" title="$2" body="$3" labels="$4" list num url m="<!-- factory:$1 -->"
  list="$(gh issue list -R "$REPO" --state all --limit 1000 --json number,body 2>/dev/null </dev/null)" || return 1
  num="$(printf '%s' "$list" | jq -r --arg m "$m" '[.[]|select((.body // "")|contains($m))|.number]|first // empty')" || return 1
  if [ -n "$num" ]; then echo "$num old"; return 0; fi
  url="$(gh issue create -R "$REPO" --title "$title" --body "$body${NL}${NL}$m" --label "$labels" 2>/dev/null </dev/null)" || return 1
  [ -n "${url##*/}" ] || return 1
  echo "${url##*/} new"
}

# split slices: .factory/briefs/N.split.md holds "- <id> <title> :: <scope>", 2-6 lines. Creates one child per slice, links them as sub-issues, parks the parent as `split`.
create_split_children(){
  local n="$1" f="$STATE/briefs/$1.split.md" lines cnt plabels labels line id title scope num st res dbid ids="" earlier="" ptitle
  [ -s "$f" ] || return 1
  lines="$(grep -E '^- ' "$f")"; cnt="$(printf '%s\n' "$lines" | grep -c .)"
  [ "$cnt" -ge 2 ] && [ "$cnt" -le 6 ] || return 1
  [ "$(printf '%s\n' "$lines" | grep -cE '^- [^ ]+( .+)? :: .+$')" = "$cnt" ] || return 1   # the title is optional: "- id :: scope" is what the Refiner often writes
  plabels="$(gh issue view "$n" -R "$REPO" --json labels --jq '.labels[].name' 2>/dev/null </dev/null)" || return 1
  labels=needs-triage
  # the project's phase labels (PROJECT_CARRY_LABELS) carry over, and no-auto; nothing else (never ready-for-agent, never risk:high from the umbrella)
  for l in $PROJECT_CARRY_LABELS no-auto; do printf '%s\n' "$plabels" | grep -qx "$l" && labels="$labels,$l"; done
  ptitle="$(gh issue view "$n" -R "$REPO" --json title --jq .title 2>/dev/null </dev/null)"
  while IFS= read -r line; do
    id="${line#- }"; id="${id%% *}"
    scope="${line##* :: }"; title="${line#- $id}"; title="${title%% :: *}"; title="${title# }"; [ -n "$title" ] || title="${ptitle:+$ptitle: }$id"
    res="$(ensure_issue "split-of #$n $id" "$title" "Part of #$n${ptitle:+ ($ptitle)}.${NL}${NL}Scope: $scope${earlier:+${NL}${NL}Earlier slices:$earlier}" "$labels")" || return 1
    read -r num st <<<"$res"
    [ -n "$num" ] || return 1
    dbid="$(gh api "repos/$REPO/issues/$num" --jq .id 2>/dev/null </dev/null)"
    if [ -n "$dbid" ]; then gh api -X POST "repos/$REPO/issues/$n/sub_issues" -F sub_issue_id="$dbid" >/dev/null 2>&1 </dev/null || log "#$n: could not link #$num as sub-issue (already linked?)"
    else log "#$n: no database id for #$num, not linked"; fi
    earlier="$earlier #$num"; ids="$ids #$num"
  done <<<"$lines"
  gh issue comment "$n" -R "$REPO" --body "🤖 factory: split into${ids}. This umbrella closes when all parts are done." >/dev/null 2>&1
  gh issue edit "$n" -R "$REPO" --remove-label needs-triage --remove-label brief-ready --add-label split >/dev/null || return 1
  digest_note split "#$n split into${ids}: ${ptitle:-}" "$n"
}

# open `split` umbrellas whose sub-issues are all done get closed (leaf PRs keep "Closes #n"; total=0 means linking failed and stays open)
close_done_parents(){
  local n t
  for n in $(gh issue list -R "$REPO" --state open --label split --limit 100 --json number --jq '.[].number' 2>/dev/null </dev/null); do
    t="$(gh api "repos/$REPO/issues/$n" --jq '.sub_issues_summary // {} | select((.total // 0) > 0 and .completed == .total) | .total' 2>/dev/null </dev/null)"
    [ -n "$t" ] || continue
    gh issue comment "$n" -R "$REPO" --body "🤖 factory: all $t parts are done." >/dev/null 2>&1
    gh issue close "$n" -R "$REPO" >/dev/null 2>&1 && digest_note merged "#$n closed: all $t parts done" "$n"
  done
}
split_lines(){
  local n
  for n in $(gh issue list -R "$REPO" --state open --label split --limit 100 --json number --jq '.[].number' 2>/dev/null </dev/null); do
    gh api "repos/$REPO/issues/$n" --jq '(.sub_issues_summary // {}) as $s | "  #\(.number) \(.title|.[0:50]) (\($s.completed // 0)/\($s.total // 0) done)\(if ($s.total // 0)==0 then " NO LINKED PARTS" else "" end)"' 2>/dev/null </dev/null
  done
}

# stdin: a brief. Prints the bullets under "**Out" that end in no tracker: #N, (v1.1), (backlog) or (new: <title>). "none" passes.
out_untagged(){
  awk '
    function chk(l,  t){
      t=tolower(l); gsub(/^[ \t]*([-*][ \t]*)?/,"",t); gsub(/[ \t.]+$/,"",t)
      if (t=="" || t=="none" || t=="n/a" || t=="-" || t=="_none_") return
      if (l ~ /(#[0-9]+|\(v1\.1\)|\(backlog\)|\(new: [^()]+\))[ \t.]*$/) return
      print l
    }
    /^## /{f=0}
    /^\*\*Out/{f=1; s=$0; sub(/^\*\*Out[^*]*\*\*[ \t]*/,"",s); chk(s); next}
    /^\*\*[A-Za-z]/{f=0}
    f && NF{chk($0)}'
}

# (new: T) in a brief becomes an issue, then the tag becomes #N. At most 3 distinct, else 1.
resolve_new_outs(){
  local n="$1" f="$2" ts t slug res num st text
  ts="$(grep -oE '\(new: [^()]+\)' "$f" | sort -u)"
  [ -n "$ts" ] || return 0
  [ "$(printf '%s\n' "$ts" | wc -l | tr -d ' ')" -le 3 ] || return 1
  text="$(cat "$f")"
  while IFS= read -r t; do
    t="${t#\(new: }"; t="${t%\)}"
    slug="$(printf '%s' "$t" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' | cut -c1-40)"
    res="$(ensure_issue "followup-of #$n $slug" "$t" "Follow-up from #$n (listed under Out in its brief): $t" needs-triage)" || return 1
    read -r num st <<<"$res"
    [ -n "$num" ] || return 1
    text="${text//"(new: $t)"/#$num}"
  done <<<"$ts"
  printf '%s\n' "$text" >"$f"
}

# READY brief: every Out bullet names its tracker (one resumed-session nudge, else failed attempt), then (new:) items become issues
refine_tags(){
  local n="$1" sid="$2" out="$3" res
  if [ -n "$(out_untagged <"$out")" ]; then
    AGENT_ROLE=refine run_agent "$ROOT" "$sid" "$MODEL_IMPL" 600 "$ALLOW_REFINE" "Every bullet under 'Out (not in this ticket)' in .factory/briefs/$n.md must end with #N (an existing issue; check 'gh issue list'), (v1.1), (backlog) or (new: <title without parentheses>), at most 3 (new:). Fix the file. Final line: RESULT: READY" 1
    record_run "$n" refine
    if limit_hit "$LAST_OUT"; then pause_for_limit "$n" refine; return 20; fi
    res="$(jq -r '.result // ""' "$LAST_OUT" 2>/dev/null)"
    echo "$res" | grep -q 'RESULT: READY' && [ -s "$out" ] && [ -z "$(out_untagged <"$out")" ] || return 1
  fi
  resolve_new_outs "$n" "$out"
}

# ---- drift audit: once per new main (at most daily), when the queue ran dry. Finds v1 features with no code and no issue.
main_sha(){ git -C "$ROOT" fetch -q origin main 2>/dev/null; git -C "$ROOT" rev-parse origin/main 2>/dev/null; }
audit_due(){   # <only-issue>
  [ -z "${1:-}" ] || return 1
  local sha last="$STATE/audit.sha"
  sha="$(main_sha)"; [ -n "$sha" ] || return 1
  [ "$sha" != "$(cat "$last" 2>/dev/null)" ] || return 1
  if [ -f "$last" ] && [ $(( $(now) - $(stat -f %m "$last") )) -lt $(( AUDIT_EVERY_HOURS * 3600 )) ]; then return 1; fi
  quota_gate || return 20   # 20 = quota pause: the caller keeps the run alive
}
# returns 0 only when it created at least one issue (the loop then refines it), 20 on quota
run_audit(){
  local in="$STATE/audit-input.md" aj="$STATE/audit.json" sid created="" cnt=0 i k t feat ev res num st rc total
  main_sha >"$STATE/audit.sha"   # before the session: a failing audit must not retry on every run
  rm -f "$aj"
  {
    echo "# Audit input"; echo; proj_audit_input
    echo; echo "## Issues (one line each: #n [state] title | Out: ...)"
    gh issue list -R "$REPO" --state all --limit 1000 --json number,title,state,stateReason,body --jq '.[]|"#\(.number) [\(.state)\(if .stateReason=="NOT_PLANNED" then ":not_planned" else "" end)] \(.title) | Out: \((.body // "")|(split("**Out")|.[1] // "")|split("\n## ")[0]|split("\n**")[0]|gsub("\\s+";" ")|.[0:300])"' 2>/dev/null </dev/null
    echo; echo "## Audit keys already used (never report these)"
    gh issue list -R "$REPO" --state all --limit 1000 --json body --jq '.[]|(.body // "")|scan("<!-- factory:audit ([^ ]+) -->")|.[0]' 2>/dev/null </dev/null
  } >"$in"
  sid="$(newid)"
  AGENT_ROLE=audit run_agent "$ROOT" "$sid" "$MODEL_IMPL" 900 "$ALLOW_AUDIT" "You audit whether the backlog matches the product. Read .factory/audit-input.md. $PROJECT_AUDIT_WORDS, check with Grep/Glob that the code exists ($PROJECT_CODE_DIRS) and that an issue (open, or closed and delivered) covers it. Report only gaps: nothing in the code AND no open issue covers it. Skip anything in an issue marked CLOSED:not_planned, anything in an issue's Out list that names a tracker, and every audit key already used. At most $AUDIT_MAX_NEW. Write .factory/audit.json as a JSON array [{\"key\":\"short-kebab-slug\",\"title\":\"imperative issue title\",\"feature\":\"the FEATURES/INDEX line\",\"evidence\":\"that line plus the paths you searched\"}], or [] when there are no gaps. Write it with the Write tool using exactly the relative path .factory/audit.json (an absolute path is blocked by a guard hook). No other output."; rc=$?
  record_run audit audit
  if limit_hit "$LAST_OUT"; then pause_for_limit audit audit; return 20; fi
  jq -e 'type=="array"' "$aj" >/dev/null 2>&1 || { log "audit: no usable audit.json (rc=$rc)"; return 1; }
  total="$(jq length "$aj")"
  for i in $(seq 0 $((total-1))); do
    [ "$cnt" -lt "$AUDIT_MAX_NEW" ] || break
    k="$(jq -r ".[$i].key // empty" "$aj" | tr -c 'a-z0-9\n-' '-' | cut -c1-60)"; t="$(jq -r ".[$i].title // empty" "$aj")"
    feat="$(jq -r ".[$i].feature // \"\"" "$aj")"; ev="$(jq -r ".[$i].evidence // \"\"" "$aj")"
    [ -n "$k" ] && [ -n "$t" ] || continue
    res="$(ensure_issue "audit $k" "$t" "Found by the factory drift audit.${NL}${NL}Feature: $feat${NL}${NL}Evidence: $ev" needs-triage,audit)" || { log "audit: could not create/check '$k'"; break; }
    read -r num st <<<"$res"
    [ "$st" = new ] || continue
    cnt=$((cnt+1)); created="$created${NL}#$num $t"
  done
  [ "$cnt" -gt 0 ] || { log "audit: no new gaps"; return 1; }
  digest_note audit "audit: $cnt backlog gap(s) filed (needs-triage):$created"
}

# stdin: a brief. 0 = safe to auto-approve: 1-8 acceptance criteria and no open questions
# stdin: a brief. Prints how many distinct AC ids it lists under "## Acceptance criteria"
