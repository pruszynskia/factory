# Code quality: all languages
Aim: code a reviewer reads once and understands. Do the first, avoid the second.
- Names say what a thing is or does (`retryCount`, `isExpired`), not how (`data2`, `handleStuff`, `tmp`).
- One job per function. Over ~40 lines or 3 nesting levels: split, or return early.
- Return early on bad input instead of wrapping the whole body in `if`.
- No magic values: a named constant says why `86400` or `"pending"` matters.
- Comment the why, never the what. Delete commented-out code and stale TODOs.
- Reuse what exists: search the repo for a helper before writing one. No second copy of the same logic.
- Smallest change that does the job. No new abstraction, option or file "for later".
- Handle errors where you can act on them. Never swallow one (`catch {}`); never log and carry on as if it worked.
- No dead code, unused imports, leftover debug output or `console.log` in shipped code.
- Tests state behavior ("rejects expired token"), not implementation, and fail if the code breaks.
- AI slop to avoid: wrappers that only forward a call, duplicate types, defensive checks for states that cannot happen, comments that restate the line, generic names, huge one-shot files.
