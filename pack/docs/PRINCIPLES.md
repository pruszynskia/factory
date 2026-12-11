# Principles

How we build, in order of priority. When two of these pull apart, the earlier one wins.

1. **Correct before clever.** A change does what its acceptance criteria say, and a test proves it. A test that would
   still pass with the feature broken proves nothing.
2. **Small and reviewable.** One issue per branch. A pull request a person can review in 15 minutes (roughly under 400
   changed lines). Bigger work is split first.
3. **Boring structure.** A new developer finds what they expect where they expect it. Code is grouped by feature, imports
   go one way, and each module has a small public entry.
4. **Explicit over implicit.** Types and schemas at the edges, typed results for expected failures, no hidden global
   state, no magic.
5. **Safe by default.** Secrets only in the environment. Personal data never in logs, analytics, errors or URLs. Every
   external input validated. Risky paths (data, auth, money, privacy) get a human review.
6. **Write it down once.** Domain words in `GLOSSARY.md`, structural decisions in `docs/adr/`, rules in `AGENTS.md`.
   Do not repeat them in code comments.
7. **Agents follow the same rules as people.** The checks that gate a merge run outside any agent, so they hold whoever
   wrote the code.
