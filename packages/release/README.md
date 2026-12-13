# @deltafold/release

`@deltafold/release` plans and applies local releases for packages modeled with
`deltafold`. You configure a release group once with your version strategy,
dependent policy, and file locations. For each release, it reads manifests and
pending change modules, calculates next versions and dependent range updates,
writes generated version modules and edits, and removes consumed pending modules.

`@deltafold/release` edits local workspace files only. It never commits, tags,
pushes, or publishes packages.

- [Install](#install)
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
  and `ReleaseFiles` workspace helpers.
- `@deltafold/release/changelog`: `bySignificance` sections and the
  `dependencies` plugin for `deltafold/changelog`.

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
	version: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
	dependents: DependentsPolicy.propose(),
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
  the shared group or per-package overrides.
- `DependentsPolicy.propose()` rewrites internal dependency ranges when a new
  version falls outside them and proposes releases for affected dependents.
- `replacements` replaces literal tokens such as `@next` across matched files
  when the target package releases.

Call `group.plan(input)` to reuse the configuration, or
`ReleaseGroup.plan("widgets", config, input)` to plan once. Both return a
`Result`. On success, the `ReleaseGroup.Plan` points back to the group. Here
`plan.group.id` is `"widgets"`.

A direct plan can omit `previous` when the package has one history head. Import
`heads` from `@deltafold/release` and call `heads(pkg)` to see the choices when
the history branches.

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
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { timeout } from "./packages/widgets/.deltafold/changes/timeout.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

export const runRelease = Effect.gen(function* () {
	const resolved = yield* ReleaseFiles.resolve(group, {
		packages: [{ package: widgets, changes: [timeout] }, adapter],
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

`ReleaseFiles.resolve` and `ReleaseFiles.prepare` never write to disk.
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
Updated Dependencies sections from recorded range updates.

```ts
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";
import { Release } from "deltafold/release";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { version as initial } from "./packages/adapter/.deltafold/versions/1.2.0.ts";
import { release } from "./packages/adapter/.deltafold/versions/2.0.0.ts";

const changelog = Changelog.make<ReleaseChangelog.DependencyMetadata>({
	sections: ReleaseChangelog.bySignificance,
	plugins: [ReleaseChangelog.dependencies()],
});

Markdown.render(
	changelog.history(adapter, {
		releases: [Release.make(initial, {}), release],
	}),
);
```

A generated module exports `release` when the version records dependency
updates. For versions without that export, supply an annotation yourself.
The example assumes the adapter history contains both versions. To include
only the second version, pass `versions: [release.version]` and
`releases: [release]`.

## Update existing projects

Upgrade `deltafold` and `@deltafold/release` together. Import `ReleaseGroup`
and `heads` from `@deltafold/release`, and `Release` from `deltafold/release`.

| Before                            | After                                            |
| --------------------------------- | ------------------------------------------------ |
| `Release.make(id, config)`        | `ReleaseGroup.make(id, config)`                  |
| `Release.plan(id, config, input)` | `ReleaseGroup.plan(id, config, input)`           |
| `Release.Release`, `Release.Plan` | `ReleaseGroup.ReleaseGroup`, `ReleaseGroup.Plan` |
| `Release.heads(pkg)`              | `heads(pkg)`                                     |
| `group.group`, `plan.release`     | `group.id`, `plan.group`                         |
| `group._tag === "Release"`        | `group._tag === "ReleaseGroup"`                  |
| `Version.withMetadata(v, data)`   | `Release.make(v, data)`                          |
| `Version.Release<M>`              | `Release.Release<M>`                             |

Update existing generated modules that call `Version.withMetadata` too.
Keep their `release` export. Annotations still have the tag `"Release"` and
plans still have the tag `"ReleasePlan"`.

## License

[MIT](https://github.com/YLfjuk/deltafold/blob/main/LICENSE)
