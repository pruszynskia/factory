# Test conventions for any stack. Sourced by lib.sh, never run on its own.
# An AC id counts when it is inside a quoted string (a test title in most languages) or in a test function name
# (test_ac1_refuses_..., TestAC1Refuses...). Comment lines never count.

ac_titled_ids(){
  grep -vE '^[[:space:]]*(#|//|--|/\*|\*)' "$1" 2>/dev/null \
    | perl -ne 'while (/(["\x27\x60])((?:\\.|(?!\1).)*)\1/g) { $t=$2; print "$1\n" while $t =~ /\b(AC\d+)\b/g } print uc("$1\n") while /\b[Tt]est_?(ac\d+)/gi' \
    | sed -E 's/^AC/AC/' | sort -u
}
ac_test_candidates(){ echo "$1" | grep -E "$PROJECT_TEST_FILES_RE"; }

# a UI ticket must add or change an end-to-end spec; with no browser tool configured this never matches a test plan
PROJECT_E2E_FILES_RE="${PROJECT_E2E_FILES_RE:-(^|/)e2e/}"
PROJECT_E2E_NAME="${PROJECT_E2E_NAME:-end-to-end}"
PROJECT_E2E_DIR="${PROJECT_E2E_DIR:-e2e/}"
PROJECT_TEST_PLAN_HEADER="${PROJECT_TEST_PLAN_HEADER:-unit / integration / e2e}"
