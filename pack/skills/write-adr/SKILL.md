---
name: write-adr
description: Record a structural decision as a short ADR in docs/adr/ - context, decision, consequences. Use when adding a feature folder, a dependency, a cross-feature import or changing a rule.
---

# Write an ADR

1. Find the next number: the highest `docs/adr/NNNN-*.md` plus one.
2. Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-short-title.md`.
3. **Context**: what forces the decision, in facts. **Decision**: what we do, in one or two sentences.
   **Consequences**: what gets easier, what gets harder, what we must keep doing.
4. Keep it under one screen. Link it from the code or doc it explains, not the other way round.
5. An ADR that replaces another marks the old one `superseded by NNNN`. Never edit an accepted ADR's decision.
