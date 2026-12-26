# @deltafold/release

`@deltafold/release` plans and applies local releases for packages modeled with
`deltafold`. You can plan a release in memory from package histories and
changes. With file locations configured, you can also read manifests, write
version modules, update dependency ranges, and remove consumed pending changes.

`@deltafold/release` edits local workspace files only. It never commits, tags,
pushes, or publishes packages.

- [Install](#install)
- [Plan in memory](#plan-in-memory)
- [Configure a release group](#configure-a-release-group)
- [Resolve, plan, and apply](#resolve-plan-and-apply)
- [Render changelogs](#render-changelogs)
- [Update existing projects](#update-existing-projects)
- [License](#license)

## Install

```sh
pnpm add -D @deltafold/release deltafold effect
```

`@deltafold/release` requires `deltafold` and `effect` 4 as peer dependencies.
Its workspace file helpers use Effect's `FileSystem` service.

- `@deltafold/release`: release groups, SemVer strategies, dependent policies,
  `ReleaseFiles` workspace helpers, and the `DependencyMetadata` type.
- `@deltafold/release/changelog`: `bySignificance` sections and the
  `dependencies` plugin for `deltafold/changelog`.
- `@deltafold/release/npm`: `Npm.ranges` for injectable npm SemVer range handling.

## Plan in memory

Register the whole group. Pass only the members with changes or overrides to
`plan`. In this example, `adapter` still shares the version calculated for
`widgets`.

```ts
import { ReleaseChange, ReleaseGroup, SemVerStrategy } from "@deltafold/release";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

const ProjectChange = ReleaseChange.define();
const retries = ProjectChange.make("add-retries", { bump: "minor" })`
	Add a retry limit.
`;
const group = ReleaseGroup.make("widgets", {
	packages: [widgets, adapter],
	change: ProjectChange,
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
});
const result = group.plan({ packages: [{ package: widgets, changes: [retries] }] });
```

The planner uses the sole head of each history. If the history branches,
`heads(pkg)` from `@deltafold/release` lists the choices. Pass a selection like
`{ package: widgets, previous: "1.5.2", changes: [retries] }` to choose a
recorded version. You can also pass a `previous` map keyed by package name.
A selection's `previous` takes precedence.

For an empty history, register `{ package: widgets, initial: "0.1.0" }`.
The first release is `0.1.0` with no previous version, even for a minor change.
You can also set `initial: manifest.version`. If that value is `4.7.2`, the
first release is `4.7.2`. Once the history records `4.7.2`, a minor change
produces `4.8.0`. The planner validates required strategy input but skips the
calculation for the initial target. To start with a prerelease, pass an exact
`version` such as `"0.1.0-beta.0"`.

Members releasing together must agree on a shared target. For a different
first target, set `version` on the package selection to release it separately
for that plan. With `drift: "any"`, unchanged packages keep their
current versions and new ones wait for their first change. Workspace
preparation requires a previous version recorded in the package history.

## Choose which packages move together

By default, the group starts from the highest recorded version among its
selected predecessors. It applies the strongest bump and aligns unchanged
members to that target. Each package keeps its own predecessor.

You can limit both the starting difference and how far unchanged packages
can lag. For example, these settings require members to start on the same
major. An unchanged member at `1.4.0` can skip `1.4.9` but joins `1.5.0`.

```ts
const strategy = SemVerStrategy.make<ReleaseChange.Metadata>({
	bump: (change) => change.metadata.bump,
});
const shared = ReleaseGroup.make("widgets", {
	change: ProjectChange,
	packages: [widgets, adapter],
	versioning: {
		strategy,
		baseline: { select: "highest", maxDrift: "minor" },
		drift: "patch",
	},
});
```

| SemVer limit   | What may differ                                                    |
| -------------- | ------------------------------------------------------------------ |
| `"none"`       | Versions must match                                                |
| `"counter"`    | Counter on the same prerelease line, such as `beta.1` and `beta.4` |
| `"prerelease"` | Tag, counter or stable status at the same numeric version          |
| `"patch"`      | Patch and prerelease within the same major and minor               |
| `"minor"`      | Minor, patch and prerelease within the same major                  |
| `"any"`        | Any component, including the major. `"major"` is an alias          |

`baseline.maxDrift` defaults to `"any"` and `drift` defaults to `"none"`.
Use `baseline: "require-matching"` to require identical starting versions or
`baseline: { version: "2.0.0" }` to calculate from a specific version.
Drift never allows downgrades, incompatible prerelease lines or skipping
a required dependency update.

Use `mode: "independent"` to calculate each package from its own history.
In this example, a minor change takes `widgets` from `1.5.2` to `1.6.0`.
The unchanged `adapter` stays at `1.4.0`. A one-off target applies to both
bare members, even when you omit `adapter`.

```ts
const separate = ReleaseGroup.make("widgets", {
	change: ProjectChange,
	packages: [widgets, adapter, { package: tools, versioning: "independent" }],
	versioning: { strategy, mode: "independent" },
});
const packages = [{ package: widgets, changes: [retries] }];
separate.plan({ packages });
separate.plan({ packages, version: "3.0.0" });
```

The explicit `"independent"` registration keeps `tools` on its own schedule
in both plans. It uses the group strategy. A registration such as
`{ package: tools, versioning: calendar }` uses its own strategy and input.
A package selection's `version` takes precedence over the plan target.

Custom schemes support `"none"` and `"any"` automatically. To add a level,
give it a predicate in `withinDrift`. For example, this scheme groups
build numbers by tens.

```ts
const batches = VersionScheme.make({
	...buildNumber,
	withinDrift: {
		batch: (left, right) => Math.floor(left / 10) === Math.floor(right / 10),
	},
});
```

A strategy that replaces the group strategy for one plan supplies its own
ordering and must support both configured limits.

## Configure a release group

Define a release change factory with `ReleaseChange.define`, then register each
package in `ReleaseGroup.make`.

```ts
import {
	DependentsPolicy,
	ReleaseChange,
	ReleaseFiles,
	ReleaseGroup,
	SemVerStrategy,
} from "@deltafold/release";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

export const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();

export const group = ReleaseGroup.make("widgets", {
	packages: [
		{
			package: widgets,
			files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
		},
		{
			package: adapter,
			files: ReleaseFiles.at("packages/adapter", { manifest: "package.json", index: false }),
		},
	],
	change: ProjectChange,
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	dependents: DependentsPolicy.auto(),
	replacements: [
		{
			files: ["packages/widgets/src/*.ts", "docs/*.md"],
			match: "@next",
			versionOf: widgets,
		},
	],
});
```

- `ReleaseChange.define` creates a headless `deltafold` `Change` factory whose
  metadata carries `bump` as `"major"`, `"minor"`, or `"patch"`. Any
  `Change.define` factory also works.
- `ReleaseFiles.at` defaults the versions directory to `.deltafold/versions` and
  keeps an `index.ts` module unless `index: false` is set.
- `SemVerStrategy.make` calculates stable and prerelease SemVer versions across
  the shared group or per-package overrides. Set `dependencyBump` (defaults to
  `"patch"`) to configure how dependency updates bump SemVer versions.
- `DependentsPolicy.auto()` separates release intent from manifest edits. It
  rewrites out-of-range internal ranges, includes affected public members in the
  release, preserves `workspace:` and `catalog:` text, and reports external
  dependents without editing or releasing them. Use `DependentsPolicy.explicit()`
  to require manual selection of affected members instead. Pass `preservedRanges:
  "release"` to bump dependents on `workspace:` or `catalog:` ranges without
  editing manifests, `external: "edit"` to rewrite external manifest ranges
  without releasing them, or `ranges` to replace or extend the default
  `Npm.ranges` from `@deltafold/release/npm`.
- `replacements` replaces literal tokens such as `@next` across matched files
  when the target package releases.

Call `group.plan(input)` to reuse the configuration, or
`ReleaseGroup.plan("widgets", config, input)` to plan once. Both return a
`Result`. On success, the `ReleaseGroup.Plan` points back to the group. Here
`plan.group.id` is `"widgets"`.

## Resolve, plan, and apply

Pending change modules live on disk before a release assigns versions to them,
for example under `packages/widgets/.deltafold/changes/timeout.ts`:

```ts
import { ProjectChange } from "../../../../.deltafold/change.ts";

export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })`
	Rename timeout to requestTimeout.
`;
```

Use `ReleaseFiles.resolve`, `group.plan`, `ReleaseFiles.prepare`, and
`ReleaseFiles.apply` to inspect and apply edits:

```ts
import { Effect, Result } from "effect";

import { ReleaseFiles } from "@deltafold/release";
import { group } from "./deltafold.config.ts";
import { timeout } from "./packages/widgets/.deltafold/changes/timeout.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

export const runRelease = Effect.gen(function* () {
	const resolved = yield* ReleaseFiles.resolve(group, {
		packages: [{ package: widgets, changes: [timeout] }],
	});

	const planned = group.plan(resolved.input);
	if (Result.isFailure(planned)) return yield* Effect.fail(planned.failure);

	const prepared = yield* ReleaseFiles.prepare(planned.success, {
		pending: ["packages/*/.deltafold/changes/*.ts"],
		snapshot: resolved.snapshot,
	});

	return yield* ReleaseFiles.apply(prepared);
});
```

`ReleaseFiles.resolve` reads every registered manifest, including the one for
`adapter`. Both `resolve` and `ReleaseFiles.prepare` leave the files untouched.
`ReleaseFiles.apply` checks that no read file or glob match changed after
preparation, writes generated version modules, manifests, and replacements, and
removes consumed pending modules. If a write fails, it restores earlier writes
where possible and fails with `ApplyFailed`, listing any paths it could not restore.

Tagged errors use the `@deltafold/release/<ErrorName>` tag format (`PlanError`,
`PrepareError`, `StalePlan`, `ApplyFailed`, and `ChangedDuringApply`):

```ts
import { Effect } from "effect";

export const applySafely = runRelease.pipe(
	Effect.catchTag("@deltafold/release/ApplyFailed", (error) =>
		Effect.logError(
			`Failed writing ${error.path}; unrestored paths: ${error.unrestored.map((entry) => entry.path).join(", ")}`,
		),
	),
);
```

## Render changelogs

Pair `deltafold/changelog` with `@deltafold/release/changelog` to group changes
under Major Changes, Minor Changes, and Patch Changes headings and append
Updated Dependencies sections from recorded dependency updates.

Keep the definitions in a module that imports no package or version, such as
`definitions.ts`, so that version modules can import it without a cycle:

```ts
import { ReleaseChange } from "@deltafold/release";
import type { DependencyMetadata } from "@deltafold/release";
import { Release } from "deltafold";

export const definitions = {
	change: ReleaseChange.define(),
	release: Release.define<DependencyMetadata>(),
};
```

```ts
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";
import { definitions } from "./definitions.ts";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { release } from "./packages/adapter/.deltafold/versions/2.0.0.ts";

const changelog = Changelog.make({
	definitions,
	sections: ReleaseChangelog.bySignificance,
	plugins: [ReleaseChangelog.dependencies()],
	missingMetadata: () => ({}),
});

Markdown.render(changelog.history(adapter, { releases: [release] }));
```

A generated module exports `release` only when the version records dependency
updates. `missingMetadata` returns `{}` for the other versions, which then render
without an Updated Dependencies section. Without `missingMetadata`, every
included version needs an annotation. To include only some versions, pass
`versions`, such as `versions: [release.version]`.

To record dependency updates for a version you wrote by hand, such as the one a
package had when it adopted deltafold, export an annotation from its module:

```ts
import { definitions } from "../../../../definitions.ts";

export const release = definitions.release.make(version, {
	dependencies: [{ dependency: "@acme/widgets", kind: "prod", version: "1.2.0" }],
});
```

Then add it to `releases`. An annotation takes precedence over
`missingMetadata`:

```ts
import { release as baseline } from "./packages/adapter/.deltafold/versions/1.2.0.ts";

Markdown.render(changelog.history(adapter, { releases: [baseline, release] }));
```

The `deltafold` README covers
[typed sections and metadata that varies across a history](https://github.com/YLfjuk/deltafold/tree/main/packages/deltafold#type-changelogs-with-definitions).

## Update existing projects

Upgrade `deltafold` and `@deltafold/release` together. Import `ReleaseGroup`
and `heads` from `@deltafold/release`, and `Release` from `deltafold/release`.

| Before                                     | After                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `Release.make(id, config)`                 | `ReleaseGroup.make(id, config)`                                                              |
| `Release.plan(id, config, input)`          | `ReleaseGroup.plan(id, config, input)`                                                       |
| `Release.Release`, `Release.Plan`          | `ReleaseGroup.ReleaseGroup`, `ReleaseGroup.Plan`                                             |
| `Release.heads(pkg)`                       | `heads(pkg)`                                                                                 |
| `group.group`, `plan.release`              | `group.id`, `plan.group`                                                                     |
| `group._tag === "Release"`                 | `group._tag === "ReleaseGroup"`                                                              |
| `Version.withMetadata(v, data)`            | `Release.make(v, data)`                                                                      |
| `Version.Release<M>`                       | `Release.Release<M>`                                                                         |
| `DependentsPolicy.propose()`               | `DependentsPolicy.auto()`                                                                    |
| `requirement.field`                        | `requirement.kind` (`"prod"`, `"peer"`, `"dev"`, `"optional"`, `"build"`, or custom)         |
| `proposal.action`                          | `proposal.release` and `proposal.edit` (optional on `Proposal`, `null` on `Decision`)        |
| `action === "cross-group"`                 | `decision.external` on `plan.dependents`                                                     |
| `participant.dependencies: string[]`       | `participant.dependencies: ReadonlyArray<VersionStrategy.DependencyReason>`                  |
| `planned.dependencies: DependencyUpdate[]` | `planned.dependencies: ReadonlyArray<ReleaseGroup.PlannedDependency>` (optional `from`/`to`) |

Update existing generated modules that call `Version.withMetadata` to use
`Release.make`, and replace `field` on recorded dependency metadata with `kind`
(`"dependencies"` to `"prod"`, `"peerDependencies"` to `"peer"`,
`"devDependencies"` to `"dev"`, `"optionalDependencies"` to `"optional"`).
Keep their `release` export. Annotations still have the tag `"Release"` and
plans still have the tag `"ReleasePlan"`.

## License

[MIT](https://github.com/YLfjuk/deltafold/blob/main/LICENSE)
