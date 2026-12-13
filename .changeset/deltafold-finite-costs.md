---
"deltafold": patch
---

History validation now reports a migration or shortcut `cost` that is not a number from 0 to `Number.MAX_SAFE_INTEGER` as `InvalidCost`, and a parallel `concurrency` that is neither a positive integer nor `"unbounded"` as `InvalidConcurrency`.
