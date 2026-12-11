---
name: split-ticket
description: Split an issue that is too big for one session into 2-6 slices that each ship on their own. Use when a brief has more than about 8 acceptance criteria or spans more than 3 features.
---

# Split a ticket

1. Read the issue and its draft brief. List the user-visible outcomes it promises.
2. Cut along outcomes, not layers: each slice delivers something a user can see or a test can prove, and leaves main
   working. "Database first, UI later" is not a split; "list view first, editing later" is.
3. Order the slices so each one builds on the last. The first slice is the thinnest end-to-end path.
4. Write one line per slice: `- <id> <title> :: <one-line scope>` (id is a short slug, no spaces).
5. Never list a slice under the parent's **Out** section: each slice becomes its own issue.

Done when: every slice has at most about 8 ACs, and nothing the parent promised is lost.
