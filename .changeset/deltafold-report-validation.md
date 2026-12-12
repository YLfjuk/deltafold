---
"deltafold": patch
---

`HandlerCoverageError`, `InteractionUnavailable`, `ExecutionFailed`, and `ExecutionInterrupted` now reject a report or occurrence that does not match its type, on construction and when decoded, and keep the given objects.
