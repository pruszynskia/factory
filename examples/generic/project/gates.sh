# Project gates for any stack: sourced by the engine's gates.sh after its own checks, never run on its own.
# Uses the engine's helpers: say, no, step <s> <label> <cmd...>, flaky <s> <label> <cmd...>, $T_CHECK, $T_TEST, $fail.

if [ -n "$PROJECT_CHECK_CMD" ]; then
  say "static checks ($PROJECT_CHECK_CMD)"
  step "$T_CHECK" "$PROJECT_CHECK_CMD" bash -c "$PROJECT_CHECK_CMD"
fi
if [ -n "$PROJECT_TEST_CMD" ]; then
  say "tests ($PROJECT_TEST_CMD)"
  flaky "$T_TEST" "$PROJECT_TEST_CMD" bash -c "$PROJECT_TEST_CMD"
fi
