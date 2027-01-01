---
name: regression-test
description: After fixing a bug, add a test that keeps it from coming back, at the earliest level that could have caught it. Use whenever you fix a bug or a review or a test run finds one.
---

# Keep a fixed bug fixed

A rule in a doc gets lost among many agents. A failing test does not.

1. Find the earliest level that could have caught the bug: a unit test before an integration test, an integration test before an end-to-end run.
2. Write the test first. Run it against the unfixed code and watch it fail for the right reason.
3. Apply the fix. The test passes.
4. Temporarily remove the fix and confirm the test fails again; put the fix back.
5. Search for the same mistake elsewhere (same function, same pattern, same kind of input). Fix each place and cover it, or list it in the pull request.
6. Name the test after the behaviour (`AC2: a long name does not widen the page`), not after the bug number.

Never fix a bug without a test. If no test is possible, say why in the pull request.
