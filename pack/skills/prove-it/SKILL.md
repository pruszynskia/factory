---
name: prove-it
description: Check that a change really made something faster, smaller or better before keeping it. Use when a change claims an improvement you can measure, such as speed, size, memory or query count.
---

# Prove an improvement

An agent that is asked to improve a number will often find a lower one, even when nothing changed. Run-to-run noise alone can look like progress.

1. Commit the current state first. That commit is the "before" version; never compare against uncommitted work.
2. Decide what to measure from the user's point of view (time to first paint, time a page takes to open), not from the implementation (calls removed). Ask a separate session that has not seen the change to pick it, so the measure cannot be chosen to flatter the change.
3. Measure the before version at least three times. The spread between those runs is the noise.
4. Measure the after version the same number of times, in the same way.
5. Verdict: **proven** only if the after result beats the before result by more than the noise. Otherwise **not proven**, even when the median is lower.
6. Report both sets of numbers and the verdict. Say what did improve internally if the user-visible number did not.

Never round a "not proven" up. If the change is worth keeping for another reason, say that reason instead.
