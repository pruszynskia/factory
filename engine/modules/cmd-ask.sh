# factory module: the chat agent. A free-text message in Slack or Telegram becomes an agent session with read
# and write access to the project: in the worktree of the ticket it names (#N), or in a fresh worktree on a
# chat/<id> branch. Changes are committed by the agent, pushed by the factory and opened as a PR that waits for
# you (never merged on its own). Each chat thread keeps its session, so a reply continues the same conversation.
# Sourced by factory.sh, never run on its own.
#   factory.sh ask --thread KEY --file F    F holds the message; the answer goes back to the chat thread KEY
#   factory.sh mergepr N                    merge PR N when its checks are green (the chat's Merge button)

: "${CHAT_TIMEOUT:=1800}" "${MODEL_CHAT:=$MODEL_IMPL}"
CHAT_DIR="$STATE/chat"

convo_get(){ jq -r --arg k "$2" '.[$k] // empty' "$CHAT_DIR/convo/$1.json" 2>/dev/null; }
convo_set(){
  local f="$CHAT_DIR/convo/$1.json" tmp; mkdir -p "$CHAT_DIR/convo"; [ -f "$f" ] || echo '{}' >"$f"
  tmp="$(mktemp)"; jq --arg k "$2" --arg v "$3" '.[$k]=$v' "$f" >"$tmp" && mv "$tmp" "$f"
}
# scrub: never send a secret back to the chat (the project's patterns plus common token shapes)
scrub(){
  perl -pe 's/(xox[abprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|\d{6,}:[A-Za-z0-9_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/[redacted]/g' |
    { if [ -n "${PROJECT_SECRET_RE:-}" ]; then perl -pe "s/$PROJECT_SECRET_RE/[redacted]/g"; else cat; fi; }
}
chat_reply(){ local k="$1"; shift; printf '%s' "$*" | scrub | node "$SCRIPTS/chat/notify.mjs" --thread "$k" ${CHAT_BUTTONS:+--buttons "$CHAT_BUTTONS"} >/dev/null 2>&1 || true; }

ask_prompt(){
  printf '%s' "You are working for the project's owner, who writes to you from chat (Slack or Telegram) and cannot see your screen.${NL}"
  printf '%s' "Read $PROJECT_GUIDE_DOCS first, as the rules for any change. You may read and change code in this checkout ($2).${NL}"
  printf '%s' "If the message asks for a change: make it, run $PROJECT_CHECK_WORDS that cover it, and commit with a clear message. Do not push and do not open a PR: the factory does both. Never edit the guardrail files (paths matching $PROJECT_GUARDRAILS_RE) unless the message names that file.${NL}"
  printf '%s' "If it is a question: answer it from the code; change nothing.${NL}"
  printf '%s' "Never print secrets, tokens or the contents of env files.${NL}"
  printf '%s' "End with your reply to the owner: plain text, under 1500 characters, what you found or changed and anything they must decide.${NL}${NL}Message:${NL}$1"
}

# ask_gates <dir> <base> <log>: the same gates as every ticket, run in the chat worktree
ask_gates(){ ( cd "$1" && with_timeout "$CHECKS_TIMEOUT" bash "$SCRIPTS/gates.sh" "$2" ) >"$3" 2>&1 </dev/null; }

cmd_ask(){
  local key="" file="" text lock rc
  while [ $# -gt 0 ]; do case "$1" in --thread) key="$2"; shift 2;; --file) file="$2"; shift 2;; *) shift;; esac; done
  case "$key" in ''|*[!A-Za-z0-9._-]*) echo "usage: factory.sh ask --thread KEY --file F"; return 2;; esac
  [ -f "$file" ] || { echo "usage: factory.sh ask --thread KEY --file F"; return 2; }
  text="$(cat "$file")"; rm -f "$file"
  lock="$CHAT_DIR/convo/$key.lock"; mkdir -p "$CHAT_DIR/convo"
  mkdir "$lock" 2>/dev/null || { chat_reply "$key" "Still working on your last message in this thread. I'll answer there first."; return 1; }
  ask_run "$key" "$text"; rc=$?
  rmdir "$lock" 2>/dev/null; CHAT_BUTTONS=""
  return $rc
}

ask_run(){
  local key="$1" text="$2" n dir branch sid resume="" base before rc reply pr="" gates=""
  quota_gate || { chat_reply "$key" "Not now: $(pause_reason 2>/dev/null || echo 'the agent budget for today is used up'). Ask again after that."; return 20; }
  dir="$(convo_get "$key" dir)"; branch="$(convo_get "$key" branch)"; sid="$(convo_get "$key" sid)"; n="$(convo_get "$key" ticket)"
  if [ -n "$sid" ] && [ -d "$dir" ]; then resume=1
  else
    n="$(printf '%s' "$text" | grep -oE '#[0-9]+' | head -n 1 | tr -d '#')"
    if [ -n "$n" ] && [ -d "$(wt_of "$n")" ]; then
      if [ "$(tget "$n" status)" = active ] && [ -d "$STATE/lock" ] && lock_alive; then chat_reply "$key" "#$n is being built right now. Send pause, wait for the current step, or ask again after it."; return 1; fi
      dir="$(wt_of "$n")"; branch="agent/$n"
    else
      n=""; branch="chat/$(date +%Y%m%d-%H%M%S)"; dir="$WT_BASE/${branch//\//-}"
      git -C "$ROOT" fetch -q origin main 2>/dev/null
      git -C "$ROOT" worktree add -q -B "$branch" "$dir" origin/main >/dev/null 2>&1 || { chat_reply "$key" "Could not create a worktree for this: git worktree add failed."; return 1; }
      proj_install "$dir" >"$STATE/logs/install-${branch//\//-}.log" 2>&1 || { chat_reply "$key" "The install command failed in the new worktree; log: $STATE/logs/install-${branch//\//-}.log"; return 1; }
    fi
    sid="$(uuidgen | tr '[:upper:]' '[:lower:]')"
    convo_set "$key" dir "$dir"; convo_set "$key" branch "$branch"; convo_set "$key" sid "$sid"; convo_set "$key" ticket "$n"
  fi
  before="$(git -C "$dir" rev-parse HEAD)"
  log "chat: ${n:+#$n }$branch: $(printf '%s' "$text" | head -n 1 | cut -c1-80)"
  AGENT_ROLE=chat run_agent "$dir" "$sid" "$MODEL_CHAT" "$CHAT_TIMEOUT" "$ALLOW_CHAT" "$(ask_prompt "$text" "$branch")" "$resume"; rc=$?
  record_run "${n:-chat}" chat
  if limit_hit "$LAST_OUT"; then chat_reply "$key" "The ${LAST_AGENT} limit was reached; nothing more was done. Ask again later."; return 20; fi
  reply="$(jq -r '.result // empty' "$LAST_OUT" 2>/dev/null)"
  [ $rc -eq 142 ] && reply="Timed out after $((CHAT_TIMEOUT/60)) minutes. ${reply}"
  [ -n "$reply" ] || reply="The agent ended without a reply (exit $rc). Log: $LAST_OUT"
  if [ "$(git -C "$dir" rev-parse HEAD)" != "$before" ]; then
    git -C "$dir" push -q -u origin "$branch" >/dev/null 2>&1 || reply="$reply${NL}${NL}⚠️ Committed, but the push of $branch failed."
    if [ -n "$n" ]; then
      reply="$reply${NL}${NL}Pushed to $branch. Tap Retry (or send 'unstack $n') to let the factory carry on from here."
      CHAT_BUTTONS="[[\"🔁 Retry #$n\",\"unstack:$n\"],$(issue_btn "$n")]"
    else
      base="$(git -C "$dir" merge-base origin/main HEAD)"
      if ask_gates "$dir" "$base" "$STATE/logs/gates-${branch//\//-}.log"; then gates="✅ gates passed"; else gates="❌ gates failed: $(grep '^FAIL' "$STATE/logs/gates-${branch//\//-}.log" | head -n 3 | tr '\n' ' ')"; fi
      pr="$(convo_get "$key" pr)"
      if [ -z "$pr" ]; then
        pr="$(cd "$dir" && gh pr create -R "$REPO" --head "$branch" --title "$(printf '%s' "$text" | head -n 1 | cut -c1-70)" \
          --body "$(printf 'Asked in chat:\n\n> %s\n\n%s\n\n%s\n\n🤖 factory chat: waits for you, never merged on its own.' "$(printf '%s' "$text" | head -c 1500)" "$(printf '%s' "$reply" | scrub)" "$gates")" \
          2>/dev/null | grep -oE '[0-9]+$')"
        [ -n "$pr" ] && { convo_set "$key" pr "$pr"; gh pr edit "$pr" -R "$REPO" --add-label needs-human-review >/dev/null 2>&1; }
      fi
      reply="$reply${NL}${NL}${pr:+PR #$pr · }$gates"
      [ -n "$pr" ] && CHAT_BUTTONS="[[\"🔀 Merge PR #$pr\",\"mergepr:$pr\"],[\"🔗 Open PR #$pr\",\"https://github.com/$REPO/pull/$pr\"]]"
    fi
  fi
  chat_reply "$key" "$reply"
}

# mergepr N: squash-merge a PR whose checks are all green (the Merge button on a chat PR)
cmd_mergepr(){
  local n="$1" bad
  bad="$(gh pr view "$n" -R "$REPO" --json statusCheckRollup --jq '[.statusCheckRollup[]|select((.conclusion // .state) as $s|($s!="SUCCESS" and $s!="NEUTRAL" and $s!="SKIPPED"))|.name // .context]|join(", ")' 2>/dev/null)" || { echo "PR #$n not found"; return 1; }
  [ -z "$bad" ] || { echo "PR #$n is not ready: $bad still running or failing"; return 1; }
  gh pr merge "$n" -R "$REPO" --squash --delete-branch >/dev/null 2>&1 && echo "PR #$n merged" || { echo "PR #$n could not be merged (conflict or branch protection): merge it on GitHub"; return 1; }
}
