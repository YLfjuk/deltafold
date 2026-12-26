---
"@deltafold/release": patch
---

Use `ReleaseGroup` for release groups and import `heads` directly from `@deltafold/release`. Replace `plan.release.group` with `plan.group.id` and match the planner tag `"ReleaseGroup"`.

In generated version modules, import `Release` from `deltafold/release` and replace `Version.withMetadata` with `Release.make`. Keep the `release` export.
