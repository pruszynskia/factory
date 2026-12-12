# factory module: command: plan. Turns an idea (new app, feature, bug) into a roadmap and GitHub issues after you approve.
# The steps and questions live in plan/*.mjs; this file only runs the agent for them. Sourced by factory.sh, never run on its own.
#   factory.sh plan "idea" | answer ID GATE VALUE | next ID | show ID | list | cancel ID | import ID STAGE FILE
#   factory.sh plan-agent ID research|roadmap     one agent run, from the prompt the plan wrote (used by plan itself)

: "${MODEL_PLAN:=$MODEL_IMPL}" "${PLAN_TIMEOUT:=1800}"

cmd_plan(){
  FACTORY_STATE="$STATE" FACTORY_ROOT="$ROOT" PLAN_REPO="$REPO" PLAN_FACTORY="$SCRIPTS/factory.sh" node "$SCRIPTS/plan/cli.mjs" "$@"
}

cmd_plan_agent(){
  local id="$1" stage="$2" pf model allow deny
  case "$id" in ''|*[!0-9a-f]*) echo "usage: factory.sh plan-agent ID research|roadmap"; return 2;; esac
  pf="$STATE/plans/$id-$stage.prompt.md"; [ -f "$pf" ] || { echo "no prompt for $stage of plan $id"; return 2; }
  quota_gate || return 20
  model="$MODEL_PLAN"; allow="$ALLOW_PLAN"; deny="$DENY"
  if [ "$stage" = research ]; then model="${MODEL_RESEARCH:-$MODEL_PLAN}"; allow="$ALLOW_PLAN,WebSearch,WebFetch"; deny="${DENY//,WebFetch,WebSearch/}"; fi
  AGENT_ROLE=plan RUN_DENY="$deny" run_agent "$ROOT" "$(newid)" "$model" "$PLAN_TIMEOUT" "$allow" "$(cat "$pf")"; local rc=$?
  record_run "plan-$id" "plan-$stage"
  if limit_hit "$LAST_OUT"; then pause_for_limit "plan-$id" "$stage"; return 20; fi
  return $rc
}
