---
"deltafold": patch
---

`HandlerCoverageError`, `InteractionUnavailable`, `ExecutionFailed`, and `ExecutionInterrupted` now reject, on construction and when decoded, a report or occurrence that does not match its type, and they keep the objects they are given.
