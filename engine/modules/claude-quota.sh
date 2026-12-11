# factory add-on: Claude plan pacing. Sourced by factory.sh, never run on its own.
# A Claude subscription has a 5-hour window and a weekly limit, which quota.py reads. This add-on starts no new session
# when either is near its cap, and spreads the weekly limit over the week (DAY_BUDGET_7D). It is on while some role runs
# on claude (CLAUDE_QUOTA=auto, the default); CLAUDE_QUOTA=on forces it, CLAUDE_QUOTA=off turns it off.
claude_quota_on(){
  case "${CLAUDE_QUOTA:-auto}" in on) return 0;; off) return 1;; esac
  uses_agent claude
}
claude_quota_gate(){
  local out rc
  out="$(python3 "$SCRIPTS/quota.py" check --cap5 "$CAP_5H" --cap7 "$CAP_7D" --day-budget "$DAY_BUDGET_7D" --state "$STATE" 2>>"$STATE/logs/quota.log")"; rc=$?
  case $rc in
    10) set_pause "$out" "5-hour window above ${CAP_5H}%"; return 1;;
    11) set_pause "$out" "weekly limit above ${CAP_7D}%"; return 1;;
    12) set_pause "$out" "today's budget of ${DAY_BUDGET_7D} points of the weekly limit is used"; return 1;;
  esac
  return 0
}
