#!/usr/bin/env bash
# PreToolUse guard. Exit 2 = block and tell Claude why.
# Always on: secrets, dangerous git, production database. Extra rules apply only when FACTORY_RUN=1.
in="$(cat)"
tool="$(jq -r '.tool_name // ""' <<<"$in")"
block(){ echo "BLOCKED: $1" >&2; exit 2; }
ALLOW="${FACTORY_CONFIG:-${CLAUDE_PROJECT_DIR:-.}/scripts/factory/config}/allowed-packages.txt"

case "$tool" in
  Read|Edit|Write)
    f="$(jq -r '.tool_input.file_path // ""' <<<"$in")"
    case "$f" in *.env.local|*.env.production*|*.env.prod*|*/.env) block "secret files are off limits";; esac
    if [ "${FACTORY_RUN:-}" = 1 ] && [ "$tool" != Read ]; then
      case "$f" in */.factory/briefs/*|*/.factory/audit.json) ;;   # Refiner and audit output
      */.claude/*|*/scripts/factory/*|*/.github/workflows/*|*/CLAUDE.md|*/.factory/*|*/supabase/tests/schema_guard.test.sql) block "guardrail file: only the human edits this";; esac
    fi;;
  Bash)
    cmd="$(jq -r '.tool_input.command // ""' <<<"$in")"
    echo "$cmd" | grep -qE 'git +(reset +--hard|clean +-[a-zA-Z]*f|branch +-D|checkout +\.|restore +\.)' && block "dangerous git command"
    # Interactive sessions may push; factory runs leave pushing to the factory.
    [ "${FACTORY_RUN:-}" = 1 ] && echo "$cmd" | grep -qE 'git +push' && block "the factory script pushes, not you"
    echo "$cmd" | grep -qE 'supabase +(db +push|link|login)|--linked|--db-url' && block "production database commands are human-only"
    echo "$cmd" | grep -qE 'factory(\.sh)? +release' && block "factory release (db push and the production branch) is owner-run only"
    echo "$cmd" | grep -qE '(cat|less|more|head|tail|grep|source|\.) +[^ |;&]*\.env(\.local|\.prod[a-z]*)' && block "secret files are off limits"
    echo "$cmd" | grep -qE '(^|[;&| ])rm +-[a-zA-Z]*[rf]' && block "rm -r / rm -f is not allowed"
    if [ "${FACTORY_RUN:-}" = 1 ]; then
      echo "$cmd" | grep -qE '(^|[;&| ])(curl|wget|sudo|ssh|scp)( |$)' && block "network and sudo are off in factory runs"
      echo "$cmd" | grep -qE '(^|[;&| ])(npx|pnpm +(dlx|create))( |$)' && block "dlx/npx would fetch unreviewed code"
      if echo "$cmd" | grep -qE '(^|[;&| ])pnpm +(add|install|i)( +-[^ ]+)* +[^- ]'; then
        rest="$(echo "$cmd" | sed -E 's/.*pnpm +(add|install|i) +//; s/[;&|].*//')"
        for w in $rest; do
          case "$w" in -*) continue;; esac
          pkg="$(echo "$w" | sed -E 's/^(@[^/]+\/[^@]+|[^@]+).*/\1/')"
          ok=1
          while IFS= read -r l; do case "$l" in ''|'#'*) continue;; esac; case "$pkg" in $l) ok=0; break;; esac; done <"$ALLOW"
          [ $ok -eq 0 ] || block "package '$pkg' is not on the allowlist. Write the reason to .factory-blocked.md and stop."
        done
      fi
    fi;;
esac
exit 0
