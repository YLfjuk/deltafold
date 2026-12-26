---
"@deltafold/release": patch
---

Breaking: replace `group.plan(input)` with `ReleasePlan.calculate(ReleaseDraft.make(group, input))`, and the group's `change` option with `definitions: { change }`. For `Release.plan(id, config, input)`, create the group with `ReleaseGroup.make` first. Import plan types from `ReleasePlan` and input types from `ReleaseDraft`.

`SemVerStrategy.make` and `VersionStrategy.make` accept `definitions` to infer the change metadata type.
