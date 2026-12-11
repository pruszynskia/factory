# factory module: command: run. Sourced by factory.sh, never run on its own.
# ---- commands
run_save(){ jq -n --arg o "$only" --arg m "$maxarg" --arg d "$day" --arg c "$count" '{only:$o,max:$m,day:$d,count:($c|tonumber)}' >"$STATE/run.json.tmp" && mv "$STATE/run.json.tmp" "$STATE/run.json"; }
# The saved run (run.json) is the run intent. It is removed only when the queue is empty, on `stop`, and for --issue runs; a quota pause,
# PAUSE flag, the daily ticket cap or a two-stuck stop keep it, so the 15-minute tick restarts the run once the cause is gone.
cmd_run(){
  local only="" maxarg="" resume=0 count=0 built=0 stuck=0 n rc f day end=cap max
  while [ $# -gt 0 ]; do case "$1" in --issue) only="$2"; shift;; --max) maxarg="$2"; shift;; --resume-run) resume=1;; esac; shift; done
  acquire_lock || { log "already running"; return 0; }
  trap release_lock EXIT
  rm -f "$STATE/STOP"; RUN_T0="$(now)"; day="$(date +%F)"
  if [ "$resume" = 1 ] && [ -f "$STATE/run.json" ]; then
    only="$(jq -r '.only // ""' "$STATE/run.json")"; maxarg="$(jq -r '.max // ""' "$STATE/run.json")"
    [ "$(jq -r '.day // ""' "$STATE/run.json")" = "$day" ] && count="$(jq -r '.count // 0' "$STATE/run.json")"   # a new date starts a new count
  fi
  run_save   # before any early return, so a run that cannot start now is still picked up by the tick
  max="${maxarg:-$MAX_TICKETS_DAY}"
  [ "$count" -lt "$max" ] || { log "daily ticket cap reached ($count of $max): continues tomorrow"; return 0; }
  [ -f "$STATE/PAUSE" ] && { log "PAUSE flag present: the run is saved"; return 0; }
  paused_now && { log "quota pause active: the run is saved"; return 0; }
  preflight; rc=$?
  [ $rc -eq 2 ] && return 0   # quota pause: set_pause already said so, the run stays saved
  [ $rc -eq 0 ] || { notify --buttons "[[\"📊 Status\",\"cmd:status\"]]" "❌ Factory preflight failed, see $STATE/logs/factory.log"; return 1; }
  REFINED_N=0
  sweep_waiting; close_done_parents
  requeue_waiting "$only"; [ $? -eq 20 ] && return 0
  if [ -z "$only" ]; then unstack_tickets; retry_stuck; rescue_stuck || return 0; rescue_red_prs || return 0; approve_ready; fi
  for f in "$STATE"/tickets/[0-9]*.json; do          # finish interrupted tickets first
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    [ "$(tget "$n" status)" = active ] || continue
    do_ticket "$n"; rc=$?; [ $rc -eq 20 ] && return 0
    [ $rc -eq 0 ] && built=$((built+1))
  done
  while :; do
    [ "$(date +%F)" = "$day" ] || { day="$(date +%F)"; count=0; run_save; }
    [ "$count" -lt "$max" ] || { end=cap; break; }
    [ -f "$STATE/STOP" ] && { log "stop requested"; end=stop; break; }
    [ -f "$STATE/PAUSE" ] && { end=pause; break; }
    if [ -n "$only" ]; then
      n="$only"
      if gh issue view "$n" -R "$REPO" --json labels --jq '.labels[].name' 2>/dev/null </dev/null | grep -qx split; then log "#$n is a split umbrella: its parts are built, not it"; break; fi
      case "$(tget "$n" status)" in done|waiting) break;; stuck) tset "$n" status active; tset "$n" reason "";; esac
    else
      n="$(next_ticket)"
      while [ -z "$n" ]; do          # nothing approved to build: refine the next briefs, approve what passes
        [ "$REFINED_N" -lt "$REFINE_PER_RUN" ] || break
        refine_pending "$(( REFINE_PER_RUN - REFINED_N < REFINE_BATCH ? REFINE_PER_RUN - REFINED_N : REFINE_BATCH ))"; rc=$?
        [ $rc -eq 20 ] && return 0
        [ "$REFINE_LAST" -gt 0 ] || { audit_due "$only"; rc=$?; [ $rc -eq 20 ] && return 0; [ $rc -eq 0 ] || break; run_audit; rc=$?; [ $rc -eq 20 ] && return 0; [ $rc -eq 0 ] && continue; break; }
        approve_ready; n="$(next_ticket)"
      done
    fi
    [ -z "$n" ] && { log "queue empty"; end=empty; break; }
    quota_gate || return 0
    do_ticket "$n"; rc=$?
    [ $rc -eq 20 ] && return 0
    count=$((count+1)); run_save
    [ $rc -eq 0 ] && built=$((built+1))
    if [ $rc -eq 30 ]; then stuck=$((stuck+1)); elif [ $rc -ne 45 ]; then stuck=0; fi   # 45 = parked behind a blocker: neither stuck nor progress
    if [ "$stuck" -eq 2 ]; then heal_env && digest_note healed "two tickets in a row got stuck: environment checked and healed, the run goes on" || log "two tickets in a row got stuck and the environment is not healthy"; fi
    [ "$stuck" -ge 3 ] && { auto_pause env "three tickets in a row got stuck"; end=stuck; break; }
    [ -n "$only" ] && break
  done
  write_report
  if [ "$end" = empty ] && [ -z "$only" ] && ci_retry_pending; then
    log "queue empty, but a PR waits for a CI retry: the run stays saved"
  elif [ -n "$only" ] || [ "$end" = empty ] || [ "$end" = stop ]; then
    rm -f "$STATE/run.json"
    log "run finished: $built ticket(s) built in this run, $count started today"
  elif [ "$end" = cap ]; then
    log "daily cap: $count ticket(s) built today (cap $max); the run continues tomorrow"
  fi
}

