# Issue brief template

The Refiner rewrites every one-line issue into this shape. The `AC` numbers become test names. Keep it short: a brief is an instruction for a builder, not an essay.

```markdown
## Goal
One or two sentences: what the user can do after this, and why it matters.

## Context
Links to the docs and issues this relies on (related #issues, ADRs). Facts only.

## Scope
**In:** …
**Out (not in this ticket):**
- <thing left out> #12 (an existing issue; check `gh issue list` first)
- <thing for later> (v1.1) or (backlog)
- <thing nobody tracks yet> (new: <issue title, no parentheses>) (max 3; the factory files the issue and rewrites this to its number)
- or just `none`. Every bullet ends with one of these tags. Never list a slice of a split here: it becomes its own issue.

## Acceptance criteria
- AC1: Given … when … then …
- AC2: …
- Every comparison, threshold, ordering or tie in scope gets its own AC naming the operator and the boundary, e.g. "AC3: equal `occurred_at` → stored state is kept (`<=`)". Do not leave it to the builder.

## Design
Screen numbers from the design index this ticket builds (e.g. `03, 12`), or `none` for non-UI work. A ticket with screens here is a UI ticket: the builder and the reviewer get a browser and compare against the design.

## Good looks like
- concrete, observable behaviour (e.g. "the error names the field that failed", "both languages have the new strings")

## Bad looks like
- concrete failures to avoid (e.g. "personal data appears in a log line", "a table without tenant scoping", "a hard-coded string")

## Test plan
| AC | How it is proven (unit / integration / e2e) |
|---|---|

## Files likely touched
Full paths in the feature folders from ARCHITECTURE.md. A touched file already near its hard cap, or a folder that would pass 15 files, gets its split named in Scope.

Risk: normal
(or `Risk: high` with one line why: migrations, auth, money, privacy)

## Blocked by
#… (one line of bare refs per blocker, e.g. `- #12`; prose is not read as a blocker)

## Assumptions
Things inferred, not stated in the docs. The owner confirms these on approval.

## Open questions
Only real owner decisions. If this section has items the issue goes to needs-info.
```
