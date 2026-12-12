# factory module: coding standards digests. Sourced by factory.sh, never run on its own.
# Short rule digests (engine/standards/digest/*.md, about 200 words each) are added to the prompts of the implement and review
# stages, only the ones the change needs. Upstream good-practice repos (engine/standards/sources.json) are watched with plain
# HTTP and a hash, so a weekly check costs no tokens; only a changed source makes one small agent session re-digest it.
#   STANDARDS=1|0               use the digests at all (default 1)
#   STANDARDS_CHECK_DAYS=7      days between upstream checks (0 = never check)
#   STANDARDS_AUTOREFRESH=1     re-digest changed sources by itself; 0 = only tell the owner
#   STANDARDS_LANGS="..."       force the digests (general typescript react python security); empty = detect from the files
# Local copies live in .factory/standards/: digest/ (refreshed digests win over the engine's), pins.json, cache/.
: "${STANDARDS:=1}" "${STANDARDS_CHECK_DAYS:=7}" "${STANDARDS_AUTOREFRESH:=1}" "${STANDARDS_LANGS:=}" "${STANDARDS_SEC_RE:=auth|session|token|secret|password|crypt|cookie|upload|webhook|sql|query|policy|rls|migration|exec\(|spawn|innerHTML}"
SD_ENGINE="$SCRIPTS/standards"; SD_LOCAL="$STATE/standards"

standards_file(){ if [ -f "$SD_LOCAL/digest/$1.md" ]; then echo "$SD_LOCAL/digest/$1.md"; else echo "$SD_ENGINE/digest/$1.md"; fi; }

# standards_langs <names...>: which digests the files call for, one per line (general always)
standards_langs(){
  local files="$1" react="${2:-}" l=general
  echo general
  echo "$files" | grep -qE '\.(ts|tsx|js|jsx|mjs|cjs)$' && echo typescript
  { echo "$files" | grep -qE '\.(tsx|jsx)$' || [ -n "$react" ]; } && echo react
  echo "$files" | grep -qE '\.py$' && echo python
  return 0
}
# standards_block <implement|review> <wt> <risk>: the text to add to a prompt; nothing when STANDARDS=0
# implement: the languages of the repo; security only on risk:high. review: the languages of the diff; security when the diff touches
# an auth/input/data path or adds such a word, or on risk:high.
standards_block(){
  local mode="$1" wt="$2" risk="${3:-}" files react="" names sec="" out="" n
  [ "$STANDARDS" = 1 ] || return 0
  if [ "$mode" = review ]; then
    files="$(git -C "$wt" diff --name-only origin/main...HEAD 2>/dev/null)"
    printf '%s' "$files" | grep -qiE "$STANDARDS_SEC_RE" && sec=1
    [ -n "$sec" ] || git -C "$wt" diff -U0 origin/main...HEAD 2>/dev/null | grep -E '^\+[^+]' | grep -qiE "$STANDARDS_SEC_RE" && sec=1
  else
    files="$(git -C "$wt" ls-files 2>/dev/null | head -n 3000)"
    grep -qE '"(react|next)"' "$wt/package.json" 2>/dev/null && react=1
  fi
  [ "$risk" = high ] && sec=1
  if [ -n "$STANDARDS_LANGS" ]; then names="$(printf '%s\n' $STANDARDS_LANGS)"; else names="$(standards_langs "$files" "$react")"; [ -n "$sec" ] && names="$names${NL}security"; fi
  for n in $names; do [ -f "$(standards_file "$n")" ] && out="$out$NL$(cat "$(standards_file "$n")")$NL"; done
  [ -n "$out" ] || return 0
  if [ "$mode" = review ]; then
    echo "Code quality digest (judge the diff against it; a miss with a concrete failing scenario is a blocking [rule] item, anything else is a note; do not nitpick what a linter covers):$out"
  else
    echo "Code quality digest (write code that already follows it; no extra files, abstractions or comments to show effort):$out"
  fi
}

# ---- upstream check: one HTTP GET per watched file, compared with the pinned hash. No agent, no tokens.
standards_sources(){ if [ -f "$SD_LOCAL/pins.json" ]; then echo "$SD_LOCAL/pins.json"; else echo "$SD_ENGINE/sources.json"; fi; }
standards_fetch(){ curl -fsSL --max-time 30 -o "$4" "https://raw.githubusercontent.com/$1/$2/$3" 2>/dev/null && [ -s "$4" ]; }
sha256_of(){ if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }
# standards_check: prints "<source-id> <file>" for every watched file whose content changed upstream; files that cannot be fetched are skipped
standards_check(){
  local src id repo br f pin got; src="$(standards_sources)"; mkdir -p "$SD_LOCAL/cache"
  jq -r '.sources[]|[.id,.repo,.branch]|@tsv' "$src" | while IFS=$'\t' read -r id repo br; do
    jq -r --arg i "$id" '.sources[]|select(.id==$i)|.pins|to_entries[]|[.key,.value]|@tsv' "$src" | while IFS=$'\t' read -r f pin; do
      got="$SD_LOCAL/fetch.tmp"; standards_fetch "$repo" "$br" "$f" "$got" || continue
      [ "$(sha256_of <"$got")" = "$pin" ] || { printf '%s %s\n' "$id" "$f"; mkdir -p "$SD_LOCAL/cache/$id/$(dirname "$f")"; cp "$got" "$SD_LOCAL/cache/$id/$f.new"; }
    done
  done
}
standards_due(){
  [ "$STANDARDS" = 1 ] && [ "$STANDARDS_CHECK_DAYS" -gt 0 ] 2>/dev/null || return 1
  local f="$SD_LOCAL/checked"; [ -f "$f" ] || return 0
  [ $(( $(now) - $(cat "$f") )) -ge $(( STANDARDS_CHECK_DAYS * 86400 )) ]
}
# standards_refresh <changed-lines>: one small agent session per changed source rewrites its digests; the pins move only when that worked
standards_refresh(){
  local changed="$1" id w="$SD_LOCAL/work" sid d f ok words
  for id in $(printf '%s\n' "$changed" | cut -d' ' -f1 | sort -u); do
    rm -rf "$w"; mkdir -p "$w/digest" "$w/upstream"
    for d in $(jq -r --arg i "$id" '.sources[]|select(.id==$i)|.digests[]' "$(standards_sources)"); do cp "$(standards_file "${d%.md}")" "$w/digest/$d"; done
    printf '%s\n' "$changed" | awk -v i="$id" '$1==i{print $2}' | while read -r f; do
      mkdir -p "$w/upstream/$(dirname "$f")"; cp "$SD_LOCAL/cache/$id/$f.new" "$w/upstream/$f"
    done
    sid="$(newid)"
    AGENT_ROLE=standards run_agent "$w" "$sid" "$MODEL_LIGHT" 600 "Read,Glob,Grep,Edit,Write" "A source of good coding practices changed upstream. The current upstream files are in upstream/. The short rule digests built from them are in digest/. Update the digests in place so they reflect real, lasting changes: add a rule only if it is concrete and checkable, drop one only if upstream dropped it. Write in your own words, do not copy sentences from upstream. Keep each digest as a short bullet list, under 250 words, same heading. Change nothing that did not change. No other output."; record_run standards standards
    limit_hit "$LAST_OUT" && { log "standards: agent limit reached, refresh later"; return 20; }
    mkdir -p "$SD_LOCAL/digest"; ok=1
    for f in "$w"/digest/*.md; do
      words="$(wc -w <"$f")"
      if head -c1 "$f" | grep -q '#' && [ "$words" -gt 40 ] && [ "$words" -lt 400 ]; then cp "$f" "$SD_LOCAL/digest/"; else ok=0; log "standards: ignored an unusable digest $(basename "$f")"; fi
    done
    [ $ok -eq 1 ] || continue
    standards_repin "$id" "$changed"
    digest_note standards "re-digested $id after an upstream change"
  done
}
# standards_repin <id> <changed>: pins.json (local copy of sources.json) gets the hashes of the files just digested
standards_repin(){
  local id="$1" changed="$2" f h tmp; [ -f "$SD_LOCAL/pins.json" ] || cp "$SD_ENGINE/sources.json" "$SD_LOCAL/pins.json"
  printf '%s\n' "$changed" | awk -v i="$id" '$1==i{print $2}' | while read -r f; do
    h="$(sha256_of <"$SD_LOCAL/cache/$id/$f.new")"; tmp="$SD_LOCAL/pins.tmp"
    jq --arg i "$id" --arg f "$f" --arg h "$h" '(.sources[]|select(.id==$i)|.pins[$f])=$h' "$SD_LOCAL/pins.json" >"$tmp" && mv "$tmp" "$SD_LOCAL/pins.json"
  done
}
# standards_tick: called by the tick. At most one check per STANDARDS_CHECK_DAYS.
standards_tick(){
  standards_due || return 0
  local changed; mkdir -p "$SD_LOCAL"; now >"$SD_LOCAL/checked"
  changed="$(standards_check)"; [ -n "$changed" ] || return 0
  if [ "$STANDARDS_AUTOREFRESH" = 1 ]; then standards_refresh "$changed"; else digest_note standards "good-practice sources changed upstream ($(printf '%s\n' "$changed" | cut -d' ' -f1 | sort -u | tr '\n' ' ')): run factory.sh standards refresh"; fi
}
cmd_standards(){
  local changed
  case "${1:-show}" in
    show) for n in general typescript react python security; do printf '%-11s %s words\n' "$n" "$(wc -w <"$(standards_file "$n")" | tr -d ' ')"; done;;
    check) changed="$(standards_check)"; if [ -n "$changed" ]; then echo "changed upstream:"; echo "$changed"; else echo "all watched sources match the pinned versions"; fi; mkdir -p "$SD_LOCAL"; now >"$SD_LOCAL/checked";;
    refresh) changed="$(standards_check)"; if [ -n "$changed" ]; then standards_refresh "$changed"; else echo "nothing changed upstream: no tokens spent"; fi; mkdir -p "$SD_LOCAL"; now >"$SD_LOCAL/checked";;
    *) echo "usage: factory.sh standards [show|check|refresh]";;
  esac
}
