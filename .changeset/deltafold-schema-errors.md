---
"deltafold": patch
---

Define every tagged error with `Schema.TaggedError`, which validates fields on construction, so `RewriteLimitExceeded` and `TooManyRoutes` take finite numbers; construct the generic executor errors with explicit type arguments, such as `new Executor.ExecutionFailed<A, E>(...)`.
