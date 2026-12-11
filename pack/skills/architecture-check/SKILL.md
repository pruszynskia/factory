---
name: architecture-check
description: Check a planned or finished change against docs/ARCHITECTURE.md and the coding standards - right folder, one-way imports, small public entries, file and folder caps. Use before building something new or when a review flags structure.
---

# Architecture check

For each file the change adds or moves:

1. **Place.** Which row of "Where does X go?" in `docs/ARCHITECTURE.md` does it match? Is it in that folder?
2. **Name.** Does the name say its one job and its kind? Can you state its reason to change in one sentence?
3. **Imports.** Do they go one way? Does anything reach into another feature's internals instead of its public entry?
4. **Size.** Is the file under its soft cap, and the folder under 15 files? If not, name the split.
5. **Decision.** Does the change create a new feature, a new dependency or a new rule? Then it needs an ADR
   (`write-adr` skill).

Report each problem as `path: what is wrong → where it should go`. No problems: say so in one line.
