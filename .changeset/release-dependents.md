---
"@deltafold/release": patch
---

Breaking: replace `DependentsPolicy.propose()` with `DependentsPolicy.auto()`. Proposals return separate `release` and `edit` intents, and `plan.dependents` sets omitted ones to `null`. Requirements, dependency updates, generated dependency metadata, and changelog records use `kind` instead of the npm `field`, and changelog records make `from` and `to` optional. `VersionStrategy.Participant.dependencies` holds `DependencyReason` records instead of package names, and `PlannedVersion.dependencies` holds `PlannedDependency` records.

Add `Npm.ranges` at `@deltafold/release/npm`, rangeless dependency edges, merging of manual requirements with discovered ones, opt-in edit-free releases for `workspace:` and `catalog:` ranges, opt-in range edits for external dependents, and `dependencyBump` on `SemVerStrategy`. Planning fails with `NonConvergent` when dependent releases never settle.
