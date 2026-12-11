# factory module: release gate. Sourced by factory.sh, never run on its own.
# ---- release gate: production deploys from the `release` branch (the hosting provider's production branch, set by the owner). A merge to main deploys
# only a preview. `factory.sh release` is the one way to move `release`, and it is the only thing that runs $PROJECT_RELEASE_APPLY
# (the project's command that applies unreleased migrations to production; project/project.env).
# Owner-run only: it needs a terminal and a typed confirmation, and the PreToolUse hook refuses it for every agent session.
git_empty_tree(){ git hash-object -t tree /dev/null; }
# migration files on origin/main that origin/release does not have yet, one per line. No release branch yet: all of them.
unreleased_migrations(){
  local base
  git -C "$ROOT" fetch -q origin main 2>/dev/null; git -C "$ROOT" fetch -q origin release 2>/dev/null
  [ -n "$PROJECT_MIGRATIONS" ] || return 0
  base="$(git -C "$ROOT" rev-parse -q --verify origin/release 2>/dev/null)" || base="$(git_empty_tree)"
  git -C "$ROOT" diff --name-only --diff-filter=A "$base" origin/main -- "$PROJECT_MIGRATIONS/" 2>/dev/null | sed 's#.*/##' | sort
}
# the digest line (nothing until the release branch exists: before that the gate is not in use)
unreleased_line(){
  local m
  git -C "$ROOT" rev-parse -q --verify origin/release >/dev/null 2>&1 || return 0
  [ -n "$PROJECT_MIGRATIONS" ] || return 0
  m="$(unreleased_migrations)"; [ -n "$m" ] || return 0
  echo "🗄 migrations merged, not released ($(printf '%s\n' "$m" | grep -c .)): $(printf '%s\n' "$m" | tr '\n' ' ')→ factory.sh release"
}
release_plan(){
  local rel m now
  git -C "$ROOT" fetch -q origin main 2>/dev/null; git -C "$ROOT" fetch -q origin release 2>/dev/null
  rel="$(git -C "$ROOT" rev-parse -q --verify origin/release 2>/dev/null)" || rel=""
  m="$(unreleased_migrations)"
  now="does not exist yet: it is created"; [ -z "$rel" ] || now="now at $(git -C "$ROOT" rev-parse --short "$rel")"
  echo "Release: origin/main $(git -C "$ROOT" rev-parse --short origin/main) -> production branch 'release' ($now)"
  echo; echo "Migrations to apply with $PROJECT_RELEASE_APPLY:"; if [ -n "$m" ]; then printf '  %s\n' $m; else echo "  none"; fi
  echo; echo "Changes going live:"
  if [ -n "$rel" ]; then git -C "$ROOT" log --oneline "$rel..origin/main" | head -n 30 | sed 's/^/  /'
  else echo "  everything on main"; fi
}
# release_do: migrations first (they are additive, so the app that is live keeps working), then the branch moves and the host deploys it.
# A failed migration apply moves nothing. The branch only ever fast-forwards, and only from a checkout that is exactly origin/main.
release_do(){
  local main rel tag
  git -C "$ROOT" fetch -q origin main || { echo "cannot fetch origin/main"; return 1; }
  git -C "$ROOT" fetch -q origin release 2>/dev/null
  main="$(git -C "$ROOT" rev-parse origin/main)"
  if [ "$(git -C "$ROOT" rev-parse HEAD)" != "$main" ] || [ -n "$(git -C "$ROOT" status --porcelain -- "${PROJECT_RELEASE_DIR:-.}/" 2>/dev/null)" ]; then
    echo "refused: $ROOT must be on origin/main ($(git -C "$ROOT" rev-parse --short origin/main)) with no changes under ${PROJECT_RELEASE_DIR:-.}/: the release applies the files on disk"; return 1
  fi
  if rel="$(git -C "$ROOT" rev-parse -q --verify origin/release 2>/dev/null)"; then
    git -C "$ROOT" merge-base --is-ancestor "$rel" "$main" || { echo "refused: release is not an ancestor of main, so it cannot be fast-forwarded. Look at it by hand."; return 1; }
    [ "$rel" != "$main" ] || { echo "release is already at main: nothing to do"; return 0; }
  fi
  if [ -n "$(unreleased_migrations)" ]; then
    ( cd "$ROOT" && $PROJECT_RELEASE_APPLY ) || { echo "$PROJECT_RELEASE_APPLY failed: release was not moved. Fix it, then run release again."; return 1; }
  fi
  git -C "$ROOT" push origin "$main:refs/heads/release" || { echo "could not move release (not a fast-forward?)"; return 1; }
  tag="release-$(date +%Y%m%d-%H%M)"
  git -C "$ROOT" tag -a "$tag" "$main" -m "release $(git -C "$ROOT" rev-parse --short "$main")" && git -C "$ROOT" push -q origin "$tag" || echo "released, but the tag $tag could not be pushed"
  echo "released $(git -C "$ROOT" rev-parse --short "$main") as $tag"
}
cmd_release(){
  local short ans
  if [ ! -t 0 ] || [ ! -t 1 ]; then echo "release is owner-run only: run 'factory.sh release' yourself, in a terminal."; return 2; fi
  release_plan
  short="$(git -C "$ROOT" rev-parse --short origin/main)"
  printf '\nType %s to apply and release (anything else cancels): ' "$short"; read -r ans
  [ "$ans" = "$short" ] || { echo "cancelled"; return 1; }
  release_do
}
