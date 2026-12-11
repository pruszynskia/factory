# Project test conventions (example: Vitest/Playwright in TypeScript, pgTAP in SQL). Sourced by lib.sh, never run on its own.
# The engine asks two things: which changed files may hold acceptance-criteria tests, and which AC ids a file names in a test title.

# ac_titled_ids <file>: the AC ids written inside a test title, one per line.
# TypeScript: the string given to it/test/describe (also .each/.skip chains, titles split over lines). SQL: a quoted pgTAP
# description, and only under supabase/tests/. Comments, identifiers and migrations never count.
ac_titled_ids(){
  case "$1" in
    supabase/tests/*.sql) grep -v '^[[:space:]]*--' "$1" | grep -oE "'[^']*'" | grep -oE '\bAC[0-9]+\b' | sort -u;;
    *.sql) ;;
    *) perl -0777 -ne 'while (/\b(?:it|test|describe)(?:\.\w+)*(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?\s*\(\s*(["\x60\x27])((?:\\.|(?!\1).)*)\1/gs) { $t = $2; while ($t =~ /\b(AC\d+)\b/g) { print "$1\n" } }' "$1" | sort -u;;
  esac
}

# ac_test_candidates <changed files, one per line>: the changed files that may hold AC tests
ac_test_candidates(){ echo "$1" | grep -E '(\.test\.tsx?|\.spec\.ts)$|^supabase/tests/.*\.sql$'; }

# a UI ticket (or a brief whose test plan names the browser tool) must add or change one of these
PROJECT_E2E_FILES_RE='^tests/e2e/.*\.spec\.ts$'
PROJECT_E2E_NAME="Playwright"
PROJECT_E2E_DIR="tests/e2e/"
PROJECT_TEST_PLAN_HEADER='unit / pgtap / playwright'   # the brief template's own table header names the tool; it is not a request
