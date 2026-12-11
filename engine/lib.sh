#!/usr/bin/env bash
# Shared by factory.sh, checks.sh, gates.sh and ac-coverage.sh (source it; needs perl, present on macOS and ubuntu runners).

# with_timeout <seconds> <command...>: runs the command in its own process group; on timeout kills the whole group
# (claude, MCP servers, dev servers) and exits 142. After a normal exit the group is killed too: a dev server or
# Playwright the session left behind would load the next checks run. External commands only, not shell functions.
with_timeout(){
  local s="$1"; shift
  perl -e '$s=shift; $pid=fork(); if(!$pid){setpgrp(0,0); exec @ARGV; exit 127}
    $SIG{ALRM}=sub{kill "TERM",-$pid; sleep 5; kill "KILL",-$pid; waitpid($pid,0); exit 142};
    $SIG{INT}=$SIG{TERM}=sub{kill "TERM",-$pid; exit 143};
    alarm $s; waitpid($pid,0); $r=$?; kill "TERM",-$pid; exit(($r&127) ? 128+($r&127) : $r>>8)' "$s" "$@"
}

# high_risk_files <globs-file> <changed files, one per line>: the changed files matching a high-risk glob, one per line
high_risk_files(){
  local globs="$1" changed="$2" g f
  [ -f "$globs" ] || return 0
  while IFS= read -r g; do
    case "$g" in ''|'#'*) continue;; esac
    while IFS= read -r f; do case "$f" in $g) echo "$f";; esac; done <<<"$changed"
  done <"$globs" | sort -u
}

# ac_test_files <id> <test files, one per line>: the files whose test titles carry the AC id (run inside the worktree)
ac_test_files(){
  local id="$1" f
  while IFS= read -r f; do [ -f "$f" ] && ac_titled_ids "$f" | grep -qx "$id" && echo "$f"; done <<<"$2"
}

# the project decides what a test title is in its languages: ac_titled_ids <file> and ac_test_candidates <changed files> (project/ac.sh)
_lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "${FACTORY_PROJECT:-}" ]; then . "$FACTORY_PROJECT/ac.sh"; elif [ -d "$_lib/project" ]; then . "$_lib/project/ac.sh"; else . "$_lib/../project/ac.sh"; fi
