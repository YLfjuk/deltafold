---
"@deltafold/release": patch
---

Replace `DependentsPolicy.propose()` with `DependentsPolicy.auto()`, separating `release` and `edit` intents on proposals and normalizing omitted fields to `null` in `plan.dependents`. Replace npm-specific `field` with ecosystem-neutral `kind` across requirements, dependency updates, generated version metadata, and changelog records (with optional `from`/`to`). Update custom strategies for `VersionStrategy.Participant.dependencies` carrying `DependencyReason` records instead of package names, and `PlannedVersion.dependencies` using `PlannedDependency`.

Add injectable npm range handling at `@deltafold/release/npm` (`Npm.ranges`), rangeless and additive dependency edges with conflict checks, opt-in releases on preserved `workspace:` and `catalog:` ranges without edits, opt-in range edits for external dependents, configurable `SemVerStrategy` `dependencyBump`, and multi-pass propagation with non-convergence detection.
