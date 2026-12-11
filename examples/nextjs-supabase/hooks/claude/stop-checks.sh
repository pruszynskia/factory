#!/usr/bin/env bash
# Stop hook: in factory implement/fix sessions only (FACTORY_STOP_CHECKS=1), refuse to finish until pnpm check, pnpm test and AC coverage pass (max 3 attempts per session).
in="$(cat)"
[ "${FACTORY_STOP_CHECKS:-}" = 1 ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
[ -f package.json ] || exit 0
[ -s .factory-blocked.md ] && exit 0            # the agent stopped on purpose
sid="$(jq -r '.session_id // "x"' <<<"$in")"
f="/tmp/factory-stop-$sid"
n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$f"
[ "$n" -gt 3 ] && exit 0
out="$( { pnpm check && pnpm test; } 2>&1 )"; rc=$?
ac=""
acs="${FACTORY_ENGINE:-scripts/factory}/ac-coverage.sh"
if [ -x "$acs" ]; then ac="$("$acs" . "${FACTORY_ISSUE:-}" "${FACTORY_STATE:-}" 2>&1)" || rc=1; fi
[ $rc -eq 0 ] && exit 0
{ echo "Checks failed (attempt $n/3). Fix the causes; do not weaken the checks."; [ -z "$ac" ] || echo "$ac"; echo "$out" | tail -n 60; } >&2
exit 2
