---
"@deltafold/release": patch
---

Replace group `version: semver` with `versioning: { strategy: semver }` and member `version: calendar` with `versioning: calendar`. Keep exact `version` targets on the plan.

Groups align by default. Use `mode: "independent"` for separate calculations or register individual members with `versioning: "independent"`. Move `baseline` from `SemVerStrategy.make` to group `versioning`. Replace `unchanged: "drift"` with `drift: "any"` or set a limit such as `"patch"`. Use `baseline.maxDrift` to check starting versions separately.
