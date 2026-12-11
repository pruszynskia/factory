# factory module: daily digest. Sourced by factory.sh, never run on its own.
# ---- the daily digest: 12 lines at most
digest_due(){
  [ "$(date +%H)" -ge "$DIGEST_HOUR" ] && [ "$(cat "$STATE/digest.date" 2>/dev/null)" != "$(date +%F)" ]
}
# events of one kind since the last digest, joined on one line
digest_kind(){ [ -f "$STATE/digest-events.jsonl" ] && jq -rs --arg k "$1" '[.[]|select(.kind==$k)|.text]|join("; ")' "$STATE/digest-events.jsonl"; }
digest_text(){
  local since l m cost runs q n acc a f
  since="$(cat "$STATE/digest.last" 2>/dev/null)"; since="${since:-0}"
  echo "📋 Factory digest $(date '+%a %d %b')"
  for l in "merged|✅ merged" "reverted|↩️ reverted" "rescued|🛟 rescued" "retry|🔁 retried" "renamed|🏷 renamed" "healed|🩹 healed" "red|🔴 red PR"; do
    m="$(digest_kind "${l%%|*}")"; [ -z "$m" ] || echo "${l#*|}: $m" | cut -c1-230
  done
  m=""
  for f in "$STATE"/tickets/[0-9]*.json; do
    [ -f "$f" ] || continue; n="$(basename "$f" .json)"
    case "$(tget "$n" status)" in
      stuck) if [ "$(tget "$n" final)" = 1 ]; then m="$m #$n FINAL;"; else a="$(tget "$n" stuck_attempts)"; m="$m #$n attempt ${a:-0}/$STUCK_MAX_ATTEMPTS;"; fi;;
      parked) m="$m #$n parked;";; esac
  done
  [ -z "$m" ] || echo "🅿️ stuck or parked:$m"
  acc="$(jq -rs --argjson s "$since" '[.[]|select(.ts>=$s)]|group_by(.kind)|map("\(length) \(.[0].kind) (\(map("#"+.issue)|join(" ")))")|join(", ")' "$STATE/accepted.jsonl" 2>/dev/null)"
  [ -z "$acc" ] || echo "🧾 auto-accepted: $acc" | cut -c1-230
  unreleased_line
  runs="$(jq -s --argjson s "$since" '[.[]|select(.ts>=$s)]|length' "$STATE/runs.jsonl" 2>/dev/null || echo 0)"
  cost="$(jq -s --argjson s "$since" '[.[]|select(.ts>=$s)|.est_cost_usd]|add // 0|.*100|round/100' "$STATE/runs.jsonl" 2>/dev/null || echo 0)"
  q="no pause"; paused_now && q="paused until $(date -r "$(jq -r .until "$STATE/paused.json")" '+%H:%M') ($(jq -r .why "$STATE/paused.json"))"
  [ ! -f "$STATE/PAUSE" ] || q="PAUSED ($(pause_kind)): $(pause_reason)"
  echo "📊 $runs Claude sessions, about \$$cost; $q"
  m="$(waiting_on_you 2>/dev/null | grep '^⏳' | sed 's/^⏳ //' | tr '\n' ';')"
  [ -z "$m" ] || echo "⏳ needs you: $m"
}
cmd_digest(){ digest_text | head -n 12; }
send_digest(){
  notify --buttons "[[\"📋 Queue\",\"cmd:queue\"],[\"▶️ Run all\",\"cmd:run\"],[\"☰ Menu\",\"menu\"]]" "$(cmd_digest)"
  : >"$STATE/digest-events.jsonl"; now >"$STATE/digest.last"; date +%F >"$STATE/digest.date"
}

