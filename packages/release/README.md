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
- [Register a workspace](#register-a-workspace)
- [Preview release steps](#preview-release-steps)
- [Render changelogs](#render-changelogs)
- [Update existing projects](#update-existing-projects)
- [License](#license)

## Install

```sh
pnpm add -D @deltafold/release deltafold effect
```

`@deltafold/release` requires `deltafold` and `effect` 4 as peer dependencies.
Its workspace file helpers use Effect's `FileSystem` service.

- `@deltafold/release`: release groups, drafts and plans, SemVer strategies,
  dependent policies, release steps, `ReleaseFiles` workspace helpers, and the
  `DependencyMetadata` type.
- `@deltafold/release/changelog`: `bySignificance` sections and the
  `dependencies` plugin for `deltafold/changelog`.
- `@deltafold/release/npm`: `Npm`, the adapter for `package.json` files and npm
  version ranges.
- `@deltafold/release/workspace`: `definePackage` and `Workspace`, which find
  packages and their manifests, and the `Adapter` types for other ecosystems.

## Plan in memory

Register the whole group, then draft a release with only the members that have
changes or overrides. In this example, `adapter` still shares the version
calculated for `widgets`.

```ts
import {
	ReleaseChange,
	ReleaseDraft,
	ReleaseGroup,
	ReleasePlan,
	SemVerStrategy,
} from "@deltafold/release";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

const ProjectChange = ReleaseChange.define();
const retries = ProjectChange.make("add-retries", { bump: "minor" })`
	Add a retry limit.
`;
const group = ReleaseGroup.make("widgets", {
	packages: [widgets, adapter],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
});
const draft = ReleaseDraft.make(group, {
	packages: [{ package: widgets, changes: [retries] }],
});
const result = ReleasePlan.calculate(draft);
```

A draft holds one group and what you want to release from it. It is plain data, so
you can copy it to try another plan. The copy is checked against the group again,
and the first draft does not change. To name a draft's type, use `typeof draft`.

```ts
const beta = ReleasePlan.calculate({
	...draft,
	input: { pre: { tag: "beta", continue: false } },
});
```

`ReleasePlan.calculate` returns a `Result`. It reads and writes nothing, and
reports invalid packages or input as a `PlanError`. A successful plan keeps the
group at `plan.group`.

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
const strategy = SemVerStrategy.make({
	definitions: { change: ProjectChange },
	bump: (change) => change.metadata.bump,
});
const shared = ReleaseGroup.make("widgets", {
	definitions: { change: ProjectChange },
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
	definitions: { change: ProjectChange },
	packages: [widgets, adapter, { package: tools, versioning: "independent" }],
	versioning: { strategy, mode: "independent" },
});
const separateDraft = ReleaseDraft.make(separate, {
	packages: [{ package: widgets, changes: [retries] }],
});
ReleasePlan.calculate(separateDraft);
ReleasePlan.calculate({ ...separateDraft, version: "3.0.0" });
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
	definitions: { change: ProjectChange },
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
- `definitions` gives the group your change factory and, optionally, your release
  factory. TypeScript takes their metadata types from it. Pass a plain object or
  the result of `Definitions.make` from `deltafold`. `SemVerStrategy.make` and
  `VersionStrategy.make` accept the same object. Pass it to a strategy that you
  create outside the group.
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
  without releasing them, or `ranges` to use one range handler for every
  dependent. The default is `Npm.ranges` from `@deltafold/release/npm`, or each
  package's own handler in a [registered workspace](#register-a-workspace).
- `replacements` replaces literal tokens such as `@next` across matched files
  when the target package releases.

## Resolve, plan, and apply

Pending change modules live on disk before a release assigns versions to them,
for example under `packages/widgets/.deltafold/changes/timeout.ts`:

```ts
import { ProjectChange } from "../../../../.deltafold/change.ts";

export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })`
	Rename timeout to requestTimeout.
`;
```

Resolve the manifests, draft and calculate the plan, then prepare the edits so
you can inspect them before applying:

```ts
import { Effect, Result } from "effect";

import { ReleaseDraft, ReleaseFiles, ReleasePlan } from "@deltafold/release";
import { group } from "./deltafold.config.ts";
import { timeout } from "./packages/widgets/.deltafold/changes/timeout.ts";
import { widgets } from "./packages/widgets/.deltafold/package.ts";

export const runRelease = Effect.gen(function* () {
	const resolved = yield* ReleaseFiles.resolve(group, {
		packages: [{ package: widgets, changes: [timeout] }],
	});

	const draft = ReleaseDraft.make(group, resolved.input);
	const planned = ReleasePlan.calculate(draft);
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
`PrepareError`, `StepFailed`, `StalePlan`, `ApplyFailed`, and `ChangedDuringApply`):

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

## Register a workspace

A workspace lists each package's directory and the adapter that edits its manifest.
The release group then lists only which packages release together. Use a workspace
in place of `files` on the group. `Workspace.resolve` refuses a member that has both.

Create `.deltafold/package.ts` in each package directory, including the workspace
root if it is a package. Export the model by name so that other code can import it,
and as the default to register it:

```ts
import { History, Package } from "deltafold";
import { version } from "./versions/1.5.2.ts";

export const widgets = Package.make("@acme/widgets", {
	history: History.make({ versions: [version], migrations: [] }),
});

export default widgets;
```

The directory that holds `.deltafold` is the package directory. Each release adds a
module to `.deltafold/versions` and lists it in the `index.ts` there. After the first
one, spread that index into the history: `versions: [version, ...versions]`.

If a package needs settings of its own, export `definePackage` as the default instead:

```ts
import { Npm } from "@deltafold/release/npm";
import { definePackage } from "@deltafold/release/workspace";
import { parser } from "../../parser/.deltafold/package.ts";

export default definePackage(widgets, {
	manifest: Npm.manifest({ path: "package.template.json" }),
	requirements: [{ dependency: parser }],
});
```

If your published code exports the model, define it in your source and import it
here. Otherwise that code also imports `@deltafold/release`, which is a development
dependency.

`requirements` lists dependencies that the manifest does not declare. Each takes a
package or its name, any `kind`, and an optional `range`. They merge with the ones
the manifest declares, and two different ranges for the same dependency and kind
fail with `RequirementConflict`. The kind defaults to `"prod"`. Only `prod`, `peer`,
and `optional` dependencies release their dependents, unless you set `releaseKinds`
on the policy.

### Discover and release

`Workspace.discover` finds the registration modules. You supply `load`, so you
choose how TypeScript modules are imported:

```ts
import { pathToFileURL } from "node:url";

import { Effect } from "effect";

import { ReleaseDraft, ReleaseFiles, ReleasePlan } from "@deltafold/release";
import { Npm } from "@deltafold/release/npm";
import { Workspace } from "@deltafold/release/workspace";

export const releaseWorkspace = Effect.gen(function* () {
	const workspace = yield* Workspace.discover({
		root: process.cwd(),
		adapter: Npm,
		exclude: ["examples/**"],
		load: (path) => Effect.tryPromise(() => import(pathToFileURL(path).href)),
	});
	const { input, snapshot } = yield* Workspace.resolve(workspace, group, {
		packages: [{ package: widgets, changes: [timeout] }],
	});
	const plan = yield* Effect.fromResult(ReleasePlan.calculate(ReleaseDraft.make(group, input)));
	const prepared = yield* ReleaseFiles.prepare(plan, {
		pending: ["packages/*/.deltafold/changes/*.ts"],
		snapshot,
	});

	yield* ReleaseFiles.apply(prepared);

	return prepared.followUps;
});
```

Discovery reads every `.deltafold/package.ts` outside `node_modules` and `.git`.
Narrow it with `include` and `exclude`. To skip discovery, list the packages:

```ts
const workspace = Workspace.make({
	adapter: Npm,
	packages: [
		{ dir: "packages/widgets", package: widgets },
		{ dir: "crates/parser", package: parser, adapter: Cargo },
	],
});
```

`prepare` uses the locations and adapters from the snapshot. It refuses if a
manifest or registration module changed since you resolved, or if you pass a
different `root`. `followUps` says what to run after `apply`, such as an install
command to update the lockfile. Nothing runs it for you.

Registering a package does not release it. A registered package outside the group
is an external dependent. The plan reports it, and `external: "edit"` updates its
ranges, but its version never changes. To scan manifests that no package registers,
such as examples, pass their globs as `manifests` to `Workspace.resolve`.

A new package needs `initial` on its group registration. A version in its manifest
is not enough.

### Support another ecosystem

An adapter reads and edits one ecosystem's manifests and ranges. Its functions take
text and return a `Result`. They do not read or write files. This one handles
`jsr.json` files and updates no dependencies in them:

```ts
import { Result, Schema } from "effect";

import { Npm } from "@deltafold/release/npm";
import type { Adapter } from "@deltafold/release/workspace";

const JsrManifest = Schema.Struct({ name: Schema.String, version: Schema.String });
const decode = Schema.decodeUnknownResult(Schema.fromJsonString(JsrManifest));

export const Jsr: Adapter = {
	manifest: ({ path = "jsr.json" } = {}) => ({
		name: "jsr",
		path,
		kinds: [],
		read: (text) =>
			decode(text).pipe(
				Result.map((manifest) => ({ ...manifest, private: false, requirements: [] })),
				Result.mapError(() => "it needs a name and a version"),
			),
		setVersion: (text, { from, to }) =>
			text.includes(`"version": "${from}"`)
				? Result.succeed(text.replace(`"version": "${from}"`, `"version": "${to}"`))
				: Result.fail(`it does not contain "version": "${from}"`),
		setRange: () => Result.fail("this adapter edits no dependencies"),
	}),
	ranges: Npm.ranges,
};
```

`prepare` reads every edited manifest back and refuses the release if anything in it
differs from the plan. Two packages cannot be registered with the same manifest file.

Leave out `setVersion` if the manifest does not manage the version. The release
then starts from the selection's `previous` or the only head of the history, and
the manifest's version is ignored.

If several settings apply, `Workspace.resolve` uses the first one in this order:

| Setting  | Order                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------ |
| Manifest | The package's `manifest`, the package's `adapter`, the workspace `adapter`                       |
| Ranges   | The policy's `ranges`, then the dependent's `ranges`, its `adapter`, and the workspace `adapter` |

`Workspace.resolve` passes the range handlers to planning as `input.defaultRanges`.
A custom policy gets them as `context.defaultRanges`. If you build a draft without
`Workspace.resolve`, the built-in policies use `Npm.ranges`.

## Preview release steps

A release often changes more than manifests. Steps describe those edits, and
`ReleaseFiles.stage` runs them in memory and returns the result.

`ReleaseFiles.apply` cannot write staged edits yet. `ReleaseFiles.prepare` refuses a
plan with steps, and `stage` refuses a plan with `replacements`. To apply a release
today, use a group without steps.

```ts
import {
	Annotate,
	File,
	ReleaseGroup,
	ReleaseStep,
	Replace,
	SemVerStrategy,
} from "@deltafold/release";

const group = ReleaseGroup.make("widgets", {
	packages: [widgets, adapter],
	definitions: { change: ProjectChange },
	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
	steps: [
		ReleaseStep.each(
			Replace.since(),
			Annotate.metadata(({ changes }) => ({ highlights: changes.map(({ id }) => id) })),
		),
		ReleaseStep.for(
			widgets,
			// A private package that widgets bundles.
			Replace.since({ files: "../internal/src/**/*" }),
			File.rename({
				files: "blog/widgets-next.md",
				to: ({ version }) => `blog/widgets-${version}.md`,
			}),
			Replace.content({
				files: "blog/widgets-*.md",
				match: "@next",
				with: ({ version }) => version,
			}),
		),
	],
});
```

Resolve the group with a [workspace](#register-a-workspace), then stage the plan:

```ts
const { input, snapshot } =
	yield *
	Workspace.resolve(workspace, group, {
		packages: [{ package: widgets, changes: [retries] }],
	});
const plan = yield * Effect.fromResult(ReleasePlan.calculate(ReleaseDraft.make(group, input)));
const staged = yield * ReleaseFiles.stage(plan, { snapshot });

for (const { before, after } of staged.changes) {
	yield * Effect.log(`${before?.path ?? "new file"} -> ${after.path}`);
}
```

Steps run in the order you list them, and each one sees the files as earlier steps
left them. Here `Replace.content` finds the announcement at its new path.

| Step                | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `File.create`       | Adds a file. The path must be free                                  |
| `File.transform`    | Changes the content, the path, or both. Return `undefined` to skip  |
| `File.rename`       | Moves files                                                         |
| `Replace.content`   | Replaces every occurrence of a literal text                         |
| `Replace.since`     | Replaces `@since @next` in TypeScript doc comments with the version |
| `Annotate.metadata` | Adds fields to the release metadata in `staged.metadata`            |

### Choose when a step runs

A step on its own runs once per release and gets every releasing package as
`releases`. Inside `ReleaseStep.each` it runs for each releasing package, and inside
`ReleaseStep.for` only when that package releases. Both add `package`, `version`,
`changes`, and `metadata` to what callbacks receive. For a single step, pass
`package: widgets` in its options in place of `ReleaseStep.for`. A step never causes
a package to release.

Paths that start with `./` or `../` are relative to the package directory, or to the
workspace root in a step on its own. Other relative paths start at the workspace
root. A path that leads outside the workspace fails, even through a link.

### Type what callbacks read

The group's `definitions` check the metadata that steps add. To type the `changes`
and `metadata` that a callback reads, pass the same definitions to the step:

```ts
Annotate.metadata(({ changes }) => ({ areas: changes.map(({ metadata }) => metadata.area) }), {
	definitions: { change: ProjectChange },
});
```

Without them, fields read as `unknown`. `dependencies` always has the type of the generated
records. The types cannot tell whether your steps set every required field, so all fields in
`staged.metadata` are optional.

### What stage checks

`stage` fails with `StepFailed` and returns no edits if a callback fails or if a step:

- writes to a path that is taken, or that differs from another only in letter case
- reads a file outside the workspace, or has a glob that a link leads outside it
- edits text that is not UTF-8
- uses another path, such as a link, to a file that an earlier step edited
- changes a workspace manifest or a file in a package's versions directory
- gives a metadata field a different value without `override: true`
- sets `dependencies`, which planning generates

It fails with `PrepareError` if a versions directory leads outside the workspace.

`staged.notices` lists steps that matched no files or replaced nothing, and
`@since @next` mentions that `Replace.since` left alone, such as those in strings and
code examples. Notices are information and never fail a release. `Replace.since` expects
source without syntax errors, and leaves a tag when it cannot tell what the text is.

When the end of an example is unclear, `Replace.since` leaves every later tag in that
comment rather than risk changing the example. It stamps tags before the first example,
and tags after a code block that:

- is not in a list or quote, and has no HTML before it
- opens on its own line, or right after `/**` or `@example` if it has no blank lines and
  is the comment's last block
- closes with the marker that opened it, such as ` ``` `, and has no other
  marker inside

It also stamps tags after `<br>`, `<hr>`, `<li>`, and `<p>`, and after a simple HTML
element such as `<code>...</code>`:

- It has no attributes, and no blank lines, square brackets, backslashes, or other HTML
  inside.
- Its end tag is on the line of its start tag, or starts a later line.

Tags stay after any other HTML, including a placeholder such as `<name>` outside
backticks. They also stay near stray or escaped backticks, after a link with a title or
unusual address, and in a comment where only some lines start with `*`.

A tag behind a tab or more than three spaces stays too, unless it is behind a single tab
and is the comment's only text. In a comment without stars, this does not count the
indentation that all lines share, if the line of `/**` is empty.

Check the notices and stamp the real tags that stay yourself. To avoid this, put `@since`
before the examples.

Callbacks are ordinary code, and `stage` cannot stop one from writing a file. Return
new content from them and leave the writing to deltafold.

## Render changelogs

Pair `deltafold/changelog` with `@deltafold/release/changelog` to group changes
under Major Changes, Minor Changes, and Patch Changes headings and append
Updated Dependencies sections from recorded dependency updates.

```ts
import type { DependencyMetadata } from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Changelog } from "deltafold/changelog";
import * as Markdown from "deltafold/markdown";
import { Release } from "deltafold/release";
import { adapter } from "./packages/adapter/.deltafold/package.ts";
import { version as initial } from "./packages/adapter/.deltafold/versions/1.2.0.ts";
import { release } from "./packages/adapter/.deltafold/versions/2.0.0.ts";

const changelog = Changelog.make<DependencyMetadata>({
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

To write annotations by hand, define a release factory. TypeScript then checks
each dependency record, and `{}` stays valid for a version without any:

```ts
const ProjectRelease = Release.define<DependencyMetadata>();

const annotated = ProjectRelease.make(release.version, {
	dependencies: [{ dependency: "@acme/widgets", kind: "prod", version: "2.0.0" }],
});
```

## Update existing projects

Upgrade `deltafold` and `@deltafold/release` together. Import `ReleaseGroup`,
`ReleaseDraft`, `ReleasePlan`, and `heads` from `@deltafold/release`, and
`Release` from `deltafold/release`.

| Before                                             | After                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `Release.make(id, config)`                         | `ReleaseGroup.make(id, config)`                                                             |
| `group.plan(input)`                                | `ReleasePlan.calculate(ReleaseDraft.make(group, input))`                                    |
| `Release.plan(id, config, input)`                  | `ReleaseGroup.make(id, config)`, then the same two calls                                    |
| `change: ProjectChange` in a group                 | `definitions: { change: ProjectChange }`                                                    |
| `Release.Release`, `Release.Plan`                  | `ReleaseGroup.ReleaseGroup`, `ReleasePlan.ReleasePlan`                                      |
| Other plan types, such as `Release.PlannedVersion` | The same name on `ReleasePlan`                                                              |
| Input types, such as `Release.Selection`           | The same name on `ReleaseDraft`. `Input` takes the group and selections                     |
| `Release.heads(pkg)`                               | `heads(pkg)`                                                                                |
| `group.group`, `plan.release`                      | `group.id`, `plan.group`                                                                    |
| `group._tag === "Release"`                         | `group._tag === "ReleaseGroup"`                                                             |
| `Version.withMetadata(v, data)`                    | `Release.make(v, data)`                                                                     |
| `Version.Release<M>`                               | `Release.Release<M>`                                                                        |
| `DependentsPolicy.propose()`                       | `DependentsPolicy.auto()`                                                                   |
| `requirement.field`                                | `requirement.kind` (`"prod"`, `"peer"`, `"dev"`, `"optional"`, `"build"`, or custom)        |
| `proposal.action`                                  | `proposal.release` and `proposal.edit` (optional on `Proposal`, `null` on `Decision`)       |
| `action === "cross-group"`                         | `decision.external` on `plan.dependents`                                                    |
| `participant.dependencies: string[]`               | `participant.dependencies: ReadonlyArray<VersionStrategy.DependencyReason>`                 |
| `planned.dependencies: DependencyUpdate[]`         | `planned.dependencies: ReadonlyArray<ReleasePlan.PlannedDependency>` (optional `from`/`to`) |

`ReleaseGroup.make` throws a `PlanError` for an invalid group, such as one with a
duplicate package. `Release.plan` returned that error in its `Result`, so catch it
if you build groups from dynamic data.

Update existing generated modules that call `Version.withMetadata` to use
`Release.make`, and replace `field` on recorded dependency metadata with `kind`
(`"dependencies"` to `"prod"`, `"peerDependencies"` to `"peer"`,
`"devDependencies"` to `"dev"`, `"optionalDependencies"` to `"optional"`).
Keep their `release` export. Annotations still have the tag `"Release"` and
plans still have the tag `"ReleasePlan"`.

## License

[MIT](https://github.com/YLfjuk/deltafold/blob/main/LICENSE)
