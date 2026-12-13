---
"@deltafold/release": patch
---

Use `ReleaseGroup` for planning and import `heads` directly from `@deltafold/release`. Replace `plan.release.group` with `plan.group.id` and match the planner tag `"ReleaseGroup"`. In generated version modules, replace `Version.withMetadata` with `Release.make` from `deltafold`. Keep the `release` export.
