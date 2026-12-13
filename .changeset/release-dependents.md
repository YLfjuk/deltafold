---
"@deltafold/release": patch
---

Replace `DependentsPolicy.propose` with `DependentsPolicy.auto` and separate `release` intent from manifest `edit` intent on policy decisions, normalizing omitted fields to `null` in plans. Replace npm-specific `field` on dependency requirements, updates, and changelog records with ecosystem-neutral `kind` (`"prod"`, `"dev"`, `"peer"`, `"optional"`, `"build"`, or custom) and optional `from`/`to` for edit-free releases.

Add injectable npm range handling at `@deltafold/release/npm` (`Npm.ranges`), rangeless and manual/resolved edge merging with conflict detection (`RequirementConflict`), edit-free releases for `workspace:` and `catalog:` ranges (`preservedRanges`), opt-in edits for external dependents (`external: "edit"`), aggregated `UnsupportedRange` diagnostics, `SemVerStrategy` `dependencyBump`, and fixed-point propagation with `NonConvergent` detection.
