#!/usr/bin/env bash
# Feature factory: turns GitHub issues into reviewed, merged PRs. Bash 3.2 compatible (macOS default).
# Engine only: everything about the project it works on lives in the project profile ($FACTORY_PROJECT, $FACTORY_CONFIG).
#   factory.sh run [--issue N] [--max N]   work the queue (or one ticket)
#   factory.sh refine [--max N]            turn one-liner issues into briefs
#   factory.sh tick                        launchd entry: resume paused/interrupted work
#   factory.sh doctor | status | queue | report | limits | agents | pause | resume | stop
#   factory.sh approve N | changes N | answer N | unstack N      (text on stdin for changes/answer/unstack)
#   factory.sh digest | revert N           the daily digest (also sent once a day by the tick); undo a merged PR
#   factory.sh release                     owner only, in a terminal: db push, then move the `release` branch (production) to main
#   factory.sh chat slack|telegram | chat-serve   connect a chat (tokens to the keychain); run the chat bot
#   factory.sh ask --thread KEY --file F | mergepr N   the chat agent (free text from Slack/Telegram); merge a green PR
#   factory.sh pick approve|answer|unstack|merge|run|revert   tickets for the chat's pickers (N<TAB>title)
#   factory.sh plan "idea" | answer ID GATE VALUE | next ID | show ID | list      idea -> roadmap + GitHub issues (asks before creating)
#   factory.sh prep N                      dry run: rebase, env files, local database for ticket N, no Claude session
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"   # this file's own dir, also when sourced (tests, where $0 is the harness)
ROOT="${FACTORY_ROOT:-$(cd "$HERE/../.." && pwd)}"
STATE="$ROOT/.factory"
WT_BASE="$(dirname "$ROOT")/$(basename "$ROOT")-wt"
mkdir -p "$STATE/logs" "$STATE/reports" "$STATE/briefs" "$STATE/tickets" "$STATE/issues"
# the project profile (project.env, hooks.sh, gates.sh, ac.sh) and its config; see docs/project-profile.md
PROJ="${FACTORY_PROJECT:-$SCRIPTS/project}"; CONF="${FACTORY_CONFIG:-$SCRIPTS/config}"
# installed by init: the engine in .factory/engine, the profile beside it in .factory/project and .factory/config
[ -d "$PROJ" ] || PROJ="$SCRIPTS/../project"; [ -d "$CONF" ] || CONF="$SCRIPTS/../config"
export FACTORY_PROJECT="$PROJ" FACTORY_CONFIG="$CONF"
[ -f "$CONF/factory.env" ] && . "$CONF/factory.env"
. "$PROJ/project.env"
. "$PROJ/hooks.sh"
# launchd gives a bare PATH: add the usual user install dir of the agent CLIs, then whatever the project's toolchain needs
export PATH="$HOME/.local/bin:$PATH"
proj_path
: "${CAP_5H:=80}" "${CAP_7D:=90}" "${MAX_TICKETS_DAY:=12}" "${DAY_BUDGET_7D:=13}"
: "${IMPL_TIMEOUT:=2700}" "${REVIEW_TIMEOUT:=1200}" "${FIX_ROUNDS:=1}" "${CI_TIMEOUT:=1500}" "${CHECKS_TIMEOUT:=3600}" "${VERIFY_TIMEOUT:=3600}" "${REVIEW_FIX_ROUNDS:=2}"
: "${MODEL_IMPL:=sonnet}" "${MODEL_REVIEW:=sonnet}" "${MODEL_REVIEW_HIGH:=opus}" "${MODEL_LIGHT:=haiku}"
: "${MODEL_FIX:=opus}" "${EFFORT_FIX:=medium}"   # anything that is a second attempt (fixer, retry, resumed implement) starts on Opus
: "${AUTO_MERGE:=1}" "${AUTO_MERGE_HIGH:=0}" "${AUTO_ANSWER:=1}" "${CI_RETRIES:=4}" "${CI_RETRY_MIN:=10}" "${DIGEST_HOUR:=20}" "${STUCK_MAX_ATTEMPTS:=3}" "${STUCK_RETRY_HOURS:=20}" "${HEAL_DOCKER_TRIES:=24}" "${AUTO_START_HOUR:=}" "${LOCK_CMD_RE:=factory\.sh}" "${HOLD_DESTRUCTIVE_SQL:=0}" "${UI_PORT:=3300}" "${DESIGN_PORT:=3199}" "${E2E_PORT_BASE:=3400}" "${REFINE_TRIES:=2}"   # 3300+: never the owner's own dev server on 3100
: "${RESCUE:=1}" "${MODEL_RESCUE:=opus}" "${EFFORT_RESCUE:=high}" "${RESCUE_TIMEOUT:=2700}"   # Rescuer: one Opus session per ticket before it is marked stuck
: "${PROJECT_STANDARDS_DOC:=docs/CODING_STANDARDS.md}" "${PROJECT_ARCH_DOC:=docs/ARCHITECTURE.md}"   # the docs pack (docs/agents-docs.md)
: "${PROJECT_GUIDE_DOCS:=AGENTS.md, docs/CODING_STANDARDS.md, docs/ARCHITECTURE.md and docs/REVIEW.md}"
: "${PROJECT_RULES_WORDS:=the product rules in AGENTS.md}"
: "${PROJECT_CARRY_LABELS:=}"   # labels a split or blocker issue inherits from its parent (besides no-auto)
: "${FACTORY_AGENT:=claude}" "${CLAUDE_QUOTA:=auto}" "${MAX_AGENT_MINUTES_DAY:=0}" "${FACTORY_CHAT:=auto}"   # agents: modules/agent.sh; Claude plan pacing: modules/claude-quota.sh
: "${REVIEW_BUDGET_USD:=5}" "${REVIEW_AGENT_LINES:=800}"
: "${AUTO_APPROVE:=1}" "${REFINE_BATCH:=3}" "${REFINE_PER_RUN:=8}" "${AUDIT_EVERY_HOURS:=24}" "${AUDIT_MAX_NEW:=5}"
export FACTORY_CHAT PROJECT_NAME REPO; [ -z "${FACTORY_CHAT_NAME:-}" ] || export FACTORY_CHAT_NAME
export FACTORY_RUN=1 FACTORY_ROOT="$ROOT" FACTORY_STATE="$STATE" FACTORY_ENGINE="$SCRIPTS"
NL=$'\n'
REFINED_N=0; REFINE_LAST=0

. "$SCRIPTS/modules/permissions.sh"
. "$SCRIPTS/modules/helpers.sh"
. "$SCRIPTS/modules/quota.sh"
. "$SCRIPTS/modules/claude-quota.sh"
. "$SCRIPTS/modules/agent.sh"
. "$SCRIPTS/modules/ui.sh"
. "$SCRIPTS/modules/ticket.sh"
. "$SCRIPTS/modules/ticket-env.sh"
. "$SCRIPTS/modules/implement.sh"
. "$SCRIPTS/modules/review.sh"
. "$SCRIPTS/modules/pr.sh"
. "$SCRIPTS/modules/merge.sh"
. "$SCRIPTS/modules/rescue.sh"
. "$SCRIPTS/modules/ticket-run.sh"
. "$SCRIPTS/modules/issues.sh"
. "$SCRIPTS/modules/queue.sh"
. "$SCRIPTS/modules/cmd-run.sh"
. "$SCRIPTS/modules/cmd-refine.sh"
. "$SCRIPTS/modules/cmd-status.sh"
. "$SCRIPTS/modules/digest.sh"
. "$SCRIPTS/modules/standards.sh"
. "$SCRIPTS/modules/revert.sh"
. "$SCRIPTS/modules/release.sh"
. "$SCRIPTS/modules/cmd-ask.sh"
. "$SCRIPTS/modules/cmd-plan.sh"

[ -n "${FACTORY_SOURCE_ONLY:-}" ] && return 0 2>/dev/null   # tests source the functions without running a command
cmd="${1:-help}"; shift || true
case "$cmd" in run|refine|tick)
  if [ -z "${FACTORY_CAFFEINATED:-}" ] && command -v caffeinate >/dev/null 2>&1; then export FACTORY_CAFFEINATED=1; exec caffeinate -i "$0" "$cmd" "$@"; fi;;
esac
case "$cmd" in
  run) cmd_run "$@";; refine) cmd_refine "$@";; tick) cmd_tick;;
  doctor) preflight && echo "preflight OK: agents answer, tools present, project ready";;
  status) cmd_status "$@";; queue) cmd_queue "$@";; report) cmd_report;; limits) if claude_quota_on; then python3 "$SCRIPTS/quota.py" show; else echo "Claude plan pacing is off (no role runs on claude)"; fi;;
  pause) echo manual >"$STATE/PAUSE"; echo "paused: no new tickets will start";;
  resume) cmd_resume;; canrun) cmd_canrun;; release) cmd_release;;
  stop) touch "$STATE/STOP"; echo "will stop after the current ticket";;
  digest) cmd_digest;;
  standards) cmd_standards "$@";;
  pick) cmd_pick "${1:-}";;
  chat) exec node "$SCRIPTS/chat/setup.mjs" "$@";;
  chat-serve) exec node "$SCRIPTS/chat/serve.mjs";;
  ask) cmd_ask "$@";;
  plan) cmd_plan "$@";; plan-agent) cmd_plan_agent "${1:-}" "${2:-}";;
  mergepr) case "${1:-}" in ''|*[!0-9]*) echo "PR number required"; exit 2;; esac; cmd_mergepr "$1";;
  agents) for r in $FACTORY_ROLES; do printf '%-10s %s\n' "$r" "$(agent_for "$r")"; done;;
  approve|changes|answer|unstack|prep|revert) case "${1:-}" in ''|*[!0-9]*) echo "issue number required"; exit 2;; esac; "cmd_$cmd" "$1";;
  *) sed -n '2,9p' "$0";;
esac
