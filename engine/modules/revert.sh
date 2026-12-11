# factory module: revert a merged PR. Sourced by factory.sh, never run on its own.
# ---- /revert N: undo a merged PR. Refused when a migration it added is already released (production has run it).
cmd_revert(){
  local n="$1" pr mc migs v wt lg
  lg="$STATE/logs/revert-$n.log"
  acquire_lock || { echo "A run is in progress: revert again when it is idle (/status)."; return 1; }
  trap release_lock EXIT
  pr="$(tget "$n" pr)"
  [ -n "$pr" ] || pr="$(gh pr list -R "$REPO" --head "agent/$n" --state merged --json number --jq '.[0].number // empty' 2>/dev/null)"
  mc="$([ -n "$pr" ] && gh pr view "$pr" -R "$REPO" --json mergeCommit --jq '.mergeCommit.oid // empty' 2>/dev/null)"
  [ -n "$mc" ] || { echo "No merged PR found for #$n."; return 1; }
  git -C "$ROOT" fetch -q origin main 2>/dev/null; git -C "$ROOT" fetch -q origin release 2>/dev/null
  git -C "$ROOT" merge-base --is-ancestor "$mc" origin/main 2>/dev/null || { echo "PR #$pr ($mc) is not on main (already reverted?)."; return 1; }
  migs="$(git -C "$ROOT" diff --name-only --diff-filter=A "$mc^" "$mc" -- "${PROJECT_MIGRATIONS:-.nomigrations}/" 2>/dev/null | sed 's#.*/##')"
  if [ -n "$migs" ] && git -C "$ROOT" rev-parse -q --verify origin/release >/dev/null 2>&1 && git -C "$ROOT" merge-base --is-ancestor "$mc" origin/release 2>/dev/null; then
    echo "Refused: PR #$pr added migration(s) that are already released: $(printf '%s' "$migs" | tr '\n' ' '). Production has run them: write a new migration instead."; return 1
  fi
  wt="$WT_BASE/revert"; [ -d "$wt" ] && git -C "$ROOT" worktree remove --force "$wt" >/dev/null 2>&1
  git -C "$ROOT" worktree add -q --detach "$wt" origin/main >"$lg" 2>&1 || { echo "Could not check out main (see $lg)."; return 1; }
  if ! ( cd "$wt" && git revert --no-edit "$mc" && git push -q origin HEAD:main ) >>"$lg" 2>&1; then
    git -C "$ROOT" worktree remove --force "$wt" >/dev/null 2>&1; echo "The revert failed (conflict, or main moved). See $lg."; return 1
  fi
  git -C "$ROOT" worktree remove --force "$wt" >/dev/null 2>&1
  gh issue reopen "$n" -R "$REPO" >/dev/null 2>&1
  gh issue comment "$n" -R "$REPO" --body "🤖 factory: PR #$pr was reverted on your request ($mc)." >/dev/null 2>&1
  tset "$n" pr ""; tset "$n" done_pr ""; tset "$n" status reverted
  digest_note reverted "#$n: PR #$pr reverted by you" "$n"
  echo "Reverted PR #$pr (#$n). Issue reopened."
}

