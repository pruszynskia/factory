#!/usr/bin/env bash
# upstream-check.sh [sources.json] [cache-dir]: free check of the watched upstream files (one HTTP GET each, no agent, no tokens).
# Prints "<source-id> <file>" for every file whose sha256 differs from its pin; saves the new copy as <cache-dir>/<id>/<file>.new.
# Files that cannot be fetched are skipped, so a network problem never looks like a change. Needs only bash, curl and jq.
here="$(cd "$(dirname "$0")" && pwd)"; src="${1:-$here/sources.json}"; cache="${2:-}"
sha(){ if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
jq -r '.sources[]|.id as $i|.repo as $r|.branch as $b|.pins|to_entries[]|[$i,$r,$b,.key,.value]|@tsv' "$src" | while IFS=$'\t' read -r id repo br f pin; do
  curl -fsSL --max-time 30 -o "$tmp" "https://raw.githubusercontent.com/$repo/$br/$f" 2>/dev/null && [ -s "$tmp" ] || continue
  [ "$(sha "$tmp")" = "$pin" ] && continue
  printf '%s %s\n' "$id" "$f"
  [ -z "$cache" ] || { mkdir -p "$cache/$id/$(dirname "$f")"; cp "$tmp" "$cache/$id/$f.new"; }
done
exit 0
