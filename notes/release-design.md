# Release design

Status: implemented in `@deltafold/release` (`packages/release`) from the
accepted design direction. Early examples are sketches; open questions and
implementation findings are listed at the end.

## Ownership

`@deltafold/release` owns release-group configuration, release planning, local
apply, optional version strategies, dependents policies, release authoring
conveniences, and its release CLI. Composition with `@deltafold/cli` is later
work. Core owns changes, versions, migrations, and release annotations.
`deltafold` and `deltafold/release` export the same `Release` namespace.
`Release.make(version, metadata)` keeps the metadata outside the version graph.
An annotation says nothing about publication.

Migrations are authored separately against assigned versions. Release tooling
does not discover or rewrite their relationships. A future NextVersion helper is
optional and not a prerequisite.

## Change contracts

Core supports `Change.make(id)` without metadata,
`Change.make(id, metadata)` with inferred metadata, and
`Change.define<Metadata>()` returning a reusable typed factory with `make`.
Identity, description, relationships, and provenance remain core concerns.
Fields called kind, breaking, or bump have no built-in core semantics.

Optional `ReleaseChange` builds on Change and requires bump metadata.
`ReleaseChange.define<ExtraMetadata>()` adds consumer fields while retaining
that contract. Consumers may instead supply any compatible custom Change
factory. The configured factory establishes the default metadata type for
policies and extensions; it is not mandatory to use ReleaseChange.

`Release.define<Metadata>()` is the matching factory for release annotations.
Its `make` requires that metadata and, like `Release.make`, keeps the literal
types of each call. The `Release.Definition` contract is structural and only
requires `make(version, metadata)`.

`Definitions<C, R>` holds optional `change` and `release` factories for named
metadata types. `Definitions.Any` accepts any of them, but its factories cannot be
called. `Definitions.make` returns its argument with the exact type, and plain
objects are equivalent. It binds nothing, assumes no version format, and validates nothing at run time.

`@deltafold/release` owns `DependencyMetadata` and `DependencyRecord` and exports
them from its root. `ReleaseChangelog` re-exports both.

Final bump metadata vocabulary is major, minor, patch. Prerelease stage is a
plan-level choice, not a property of individual changes.

## Group configuration and planning

```ts
const definitions = Definitions.make({ change: ProjectChange, release: ProjectRelease });
const strategy = SemVerStrategy.make({ definitions, bump: (change) => change.metadata.bump });

const group = ReleaseGroup.make("widgets", {
	packages: [
		{
			package: widgets,
			files: ReleaseFiles.at("packages/widgets", { manifest: "package.json" }),
		},
		{
			package: widgetsReact,
			files: ReleaseFiles.at("packages/react", { manifest: "package.json" }),
		},
		{
			package: tools,
			versioning: toolsStrategy,
			files: { manifest: "packages/tools/package.json", versions: "packages/tools/history" },
		},
	],
	definitions,
	versioning: {
		strategy,
		baseline: { select: "highest", maxDrift: "minor" },
		drift: "patch",
	},
	dependents: DependentsPolicy.auto(),
	replacements: [
		{
			files: ["packages/widgets/src/**/*.ts", "docs/**/*.md"],
			exclude: ["**/generated/**"],
			match: "@next",
			versionOf: widgets,
		},
	],
});

const resolved = ReleaseFiles.resolve(group, {
	root: workspaceRoot,
	base: configDirectory,
	packages: [{ package: widgets, changes: widgetChanges }],
	input: { pre: { tag: "beta", continue: true } },
});
const planned = Effect.map(resolved, ({ input }) =>
	ReleasePlan.calculate(ReleaseDraft.make(group, input)),
);
```

`ReleaseGroup.make` takes a stable group ID. The resulting group has the tag
`"ReleaseGroup"` and exposes that ID as `group.id`. It is configuration and has
no methods. The group can release only registered packages. A draft assigns
changes to packages, so several packages can share a change.

`definitions` holds the project's factories. A group requires `change`, because
its metadata type decides which changes the group accepts. `release` is optional,
and its metadata type reaches `plan.group`. Without it, release metadata can be
anything and reads as `unknown`. Planning does not call either factory.
`SemVerStrategy.make` and `VersionStrategy.make` accept the same definitions, so
a strategy created outside a group gets the change metadata type too. TypeScript
cannot infer an inline strategy in these places, so create it first:

- next to a SemVer limit in `baseline` or `drift`
- as a member override in a group whose members follow different input rules
- as a member override that adds its own `input` to a shared member

### Drafts and plans

`ReleaseDraft.make(group, input)` attaches the input to exactly one group. The
draft is flat, plain data with the tag `"ReleaseDraft"`: `group`, `packages`, and
the per-run options. It never fails, and input cannot replace the group or the
tag. Edit a draft by copying it.

`ReleasePlan.calculate(draft)` is the only way to calculate a plan. It is pure
and returns a `Result` with the plan or a `PlanError`. Its parameter repeats the
type checks of `ReleaseDraft.make`, so an edited copy still needs registered
packages and every required strategy input. It also validates the group again,
because a copied group skips `ReleaseGroup.make`. A successful plan keeps the
group at `plan.group` and the tag `"ReleasePlan"`. When a draft's group is a
union of group types, the draft must be valid for each of them.

For planning in memory, register packages directly with `packages: [widgets,
widgetsReact, { package: tools, versioning: toolsStrategy }]`. Omission from the
plan means no changes or overrides. Members still participate in registration
order, including alignment and dependent releases. Only workspace operations
require file locations.

### Previous versions

The planner uses the selection's `previous`, then the plan's `previous` map,
then the sole history head. `ReleaseFiles.resolve` reads every manifest.
It uses the manifest version for `previous` unless the member has an empty
history and an `initial` target. A stated version must exist in the history
(`UnknownPrevious`). With several heads and no stated version,
`PreviousRequired` names every ambiguous package and its heads. `heads(pkg)`
lists the choices.

An empty history needs an explicit `initial` on the registration
(`NoPrevious`). This names the first target, with no ancestor. For example,
`initial: manifest.version` at `4.7.2` produces `4.7.2` even for a minor
change. Once the history records `4.7.2`, the planner ignores `initial` and
a minor change produces `4.8.0`. Each member reports `previousFrom` as
`stated`, `history-head`, or `initial`. A new version must differ from
every version in the history (`ExistingVersion`).

Only established members supply predecessors to the strategy. A first release
must match the shared target or use a one-off package `version`. When only new
members have changes, their initial target sets the shared version. The group's
`drift: "any"` keeps unchanged members out of the release even when a first
target sets the version. Once the dependents policy requests a release for a
drifting dependent without changes, that dependent gets its own
`dependencyBump` (default `"patch"`). If that version would lag the shared
target by more than `drift` allows, the dependent takes the shared target
instead. For a public member and a kind in `releaseKinds`, the built-in
policies request one when they edit the range, for a rangeless edge by default,
and for a `workspace:` or `catalog:` edge with `preservedRanges: "release"`.
Custom policies can request one for any member edge. An ordinary range that
needs no edit does not request a release. An inactive package awaiting its
first release has `version: undefined`. Workspace preparation requires a
recorded predecessor before it can generate a version module.

Releasing from a version that already has later versions forks beside them. It
is allowed for now: it can be intentional, or come from a stale manifest or a
bad merge. The plan's explanations note each such fork and the later versions.
A refusal with an explicit acknowledgement was considered and deferred.

Bare members inherit `versioning.strategy` and share one calculation by default.
With `mode: "independent"`, each member uses its own history. Only shared groups
accept `baseline` and `drift`. A member with `versioning: "independent"` uses
the inherited strategy separately. A member with `versioning: calendar`
uses that strategy separately. Neither participates in shared calculations.

A literal plan `version` bypasses calculation for all inheriting members.
In independent mode, `version: "3.0.0"` targets both a changed member at
`1.5.2` and an omitted member at `1.4.0`. Without the literal the omitted
member stays at `1.4.0` unless a dependency requires a release. Explicit
independent registrations and member strategies keep their own calculations.
A package's plan `version` wins.

Per-run options override configured defaults at the same level; per-package
options override root settings. Arrays such as `replacements` replace rather than
concatenate, and an empty list explicitly disables them. `requirements` is an
explicit exception: edges merge across group config, plan input, and resolved
manifests, and an empty list contributes no edges without erasing discovered ones.
Strategy input, such as SemVer's `pre`, is also an exception: it exists only on
plan input and never on `ReleaseGroup.make`. The plan's `input` goes to the group strategy.
Independent members can override it. A member with its own strategy takes
that strategy's input on the selection.

## Version strategies and baselines

The planner does not know any version format. A `VersionScheme<V>` names a
format and gives `decode`, `encode`, and an `order`. A `VersionStrategy` is a
callable built only by `VersionStrategy.make({ name, scheme, input?, calculate })`;
plain functions are refused (`NotAStrategy`). It receives `{ participants, input, baseline, drift }`,
where each participant has its decoded `previous`, its `ancestry`, changes, and
dependency updates, and returns `{ version, versions?, unchanged?, details? }`.
`versions` gives individual participants another version or their own details.
`input` is a Standard Schema for per-plan input, required when the strategy
declares an input type; without it the input type is `undefined`. The planner
runs the schema synchronously before each calculation, refuses its issues and
asynchronous validation with `InvalidInput`, and passes the schema's output to
the strategy. Input is required in plan types when its type does not accept
`undefined`. Strategies must be pure and synchronous: the planner may
call one several times for a plan. `VersionStrategy.refuse(message)` reports
`StrategyRefused`, naming the strategy; any other thrown error, including a
`PlanError`, is reported as `InvalidStrategyResult`. Only the built-in SemVer
strategy's own diagnostics pass through as they are. External data is resolved before planning.

The planner decodes previous versions and literal targets, builds ancestry, runs
strategies, checks downgrades with the scheme's order, and encodes results. A
literal target is used exactly as written, with no strategy call: the scheme
decodes it for checks, and its spelling is kept.

`SemVerStrategy` is the optional built-in strategy. Its versions are Effect's
`SemVer.SemVer`, an unstable Effect module, so `effect` changes may need
adjustments here; a type contract test pins the shape, and CI may later run
against Effect's latest release. Its input is `{ pre?, target? }`, and each
planned version's `details.line` is the prerelease line it lands on. Details
are absent when the strategy did not calculate that version.
`SemVerStrategy.encodeLine` turns a line into strings for output.

The default `baseline: "highest"` selects one complete version by scheme
order. `baseline: { select: "highest", maxDrift: "minor" }` checks all
established shared predecessors before calculation. The limit defaults to
`"any"`. `"require-matching"` requires equal predecessors.
`baseline: { version: "1.9.0" }` supplies a calculation baseline directly.
Every generated version still points to its actual predecessor.

`drift` bounds the gap between an unchanged member and the shared target.
With `"none"` (the default) the member aligns. With `"any"` it can stay put.
The active scheme's `withinDrift` maps each additional level to a predicate.
A replacement strategy supplies the order and predicates for both checks.
An unsupported level fails with `InvalidInput` before calculation, even
when every member has changes. A literal target skips those checks.
SemVer levels name the highest component that may differ. `"counter"`
requires one numeric version and tag. `"prerelease"` also admits different
tags and stable status at that numeric version. `"patch"` requires the
same major and minor, and `"minor"` requires the same major. Prefer `"any"`
for unrestricted drift. Its alias `"major"` also allows `1.4.0` to lag behind
`3.0.0`. Both preserve line compatibility, required dependency releases and
downgrade checks. The strategy receives a boolean indicating whether the
group permits drift.

## Prerelease behavior

These rules belong to `SemVerStrategy`. Omitting `pre` from its input means
stable output. A prerelease requires the full object
`pre: { tag: string, continue: boolean }`; both fields are required. No boolean
or string shortcuts, inherited pre default, or configured-default-tag behavior.

continue false starts a prerelease line. continue true continues its target
unless bump intent requires a higher one. A target never lowers, so new patch
changes do not lower a line already preparing a major release.

Lines are derived, never recorded. `2.0.0-beta.3` is on the line with target
2.0.0 (the id without its prerelease part), tag `beta`, and counter 3; its
baseline is its nearest stable ancestor, found through `previous`. Only
prerelease ids shaped `<target>-<tag>.<counter>` form a line. Packages share a
line when target and tag match. Because the target never lowers, no accumulated
bump needs to be kept: escalation compares the new intent, applied to the
baseline, with the current target.

Example from stable 1.5.2: patch starts 1.5.3-beta.0; another patch continues at
1.5.3-beta.1; a major elevates to 2.0.0-beta.0; another patch continues at
2.0.0-beta.1. Reset the counter to zero when tag or numeric target changes;
otherwise increment it. No-downgrade checks still apply to tag transitions.
Continuing from a stable version, or from a prerelease that is not shaped like a
line, is a planning error.

A `target` given with `pre` is the stable version the line prepares, not the
prerelease itself: from 1.5.2, `input: { pre: { tag: "beta", continue: false },
target: "3.0.0" }` gives 3.0.0-beta.0, and continuing gives 3.0.0-beta.1.
Continuing never lowers a line's target, so a later calculated target below
3.0.0 keeps 3.0.0. A prerelease `target` with `pre` is an error, and a target
below the line fails the no-downgrade check. A plan-level literal `version` is
always the exact version.

The plan's configured tag determines the output identifier even with mixed
baselines. A shared calculation uses a consistent stage choice.

A shared calculation continues one line. Participants on a stable version
join it, following the group's alignment rule: in an aligned group they take the
shared prerelease version; in a drifting group they join the same line (target
and tag) with their own counter, starting at 0, and every package keeps its own
counter from then on. From widgets at 2.0.0-beta.1 and react at stable 1.5.2,
both with changes, an aligned group gives both 2.0.0-beta.2, and a drifting
group gives widgets 2.0.0-beta.2 and react 2.0.0-beta.0. Participants with
different lines cannot share a calculation.
Prerelease identifiers are arbitrary SemVer identifiers. npm dist-tags are out of
scope: they belong to the publish step.

Superseded: premajor/preminor/prepatch/prerelease as separate change bump values;
per-change pre intent; mixed-intention mode; pre true, pre "continue", and
inherited default tags. Use magnitude metadata plus the plan-level object.

### Stable promotion

A stable plan from a prerelease records exactly the changes it is given. The
author chooses them; deltafold does not collect them automatically. A change may
be left out because it was reverted on the line, or because it fixed a problem
only a prerelease had.

To help with the choice, `SemVerStrategy.prereleaseChanges(pkg, from)` lists the changes
on the line since its last stable ancestor. It follows `previous` and reports, for
each change, the prereleases that contain it and the changes on the line that
revert it or that it reverts. It selects nothing. A release CLI command will
present the same listing, and authors may use their own tooling instead.

The stable version is the line's target, raised when selected changes need a
stronger bump from the line's baseline. Promotion needs a line-shaped prerelease,
as continuing a line does.

## Dependency policy

`DependentsPolicy.auto` includes affected members in the release and edits their
ranges. `DependentsPolicy.explicit` passes dependency reasons to already-releasing
members and reports unselected members as missing selections. Custom synchronous
policies are supported. Policies separate `release` intent from `edit` intent;
consumers may omit either, and the planner normalizes both to `null` in
`plan.dependents`. Resolve propagation before review; apply never discovers new
participants.

Dependency edges use ecosystem-neutral `kind` (`"prod"`, `"dev"`, `"peer"`,
`"optional"`, `"build"`, or custom strings) and accept package references or
package IDs, optional `range` (supporting rangeless edges), optional `manifest`,
and optional `private`. Manual edges from group config, plan input, and
`ReleaseFiles.resolve` merge with manifest-resolved edges. Omitted optional facts
fill from known data before `private` normalizes to `false`; explicit conflicts
fail together with `RequirementConflict`.

External dependents are reported with `external: true` and no edits by default.
`external: "edit"` opts into rewriting external manifest ranges while never
implicitly releasing non-members.

Generic planning is range-free. Policies and range handlers resolve edits to
concrete `{ to }` strings or `{ unsupported: true }`, and the planner aggregates
all unsupported required rewrites into one `UnsupportedRange` error. Injectable
npm range handling lives at `Npm.ranges` in `@deltafold/release/npm` and serves
as the default for built-in policies. `Npm.ranges` preserves `workspace:` and
`catalog:` text, checks npm SemVer range satisfaction, validates canonical
SemVer targets (stripping build metadata only from emitted ranges while keeping
operator, prerelease, and literal package versions intact), and rewrites `^`,
`~`, and exact ranges. Both built-in policies take `updateRanges`
(`"out-of-range"`, `"always"`, or `"never"`), `preservedRanges` (`"none"` or
`"release"` for edit-free releases on `workspace:` and `catalog:` ranges),
`rangeless` (`"release"` or `"none"`), `releaseKinds`, `external`, and `ranges`.
Ordinary ranges left unchanged (satisfied under `"out-of-range"`, unchanged text
under `"always"`, or any ordinary range under `"never"`) produce neither edits
nor range-driven releases; edit-free releases require `preservedRanges: "release"`,
`rangeless: "release"`, or a custom policy.

Every applicable dependency reason passes to the version strategy as a
`VersionStrategy.DependencyReason`, including for already-selected and aligned
members. `SemVerStrategy` takes the strongest bump across authored changes and
dependency reasons, defaulting dependency intent to `"patch"` with configurable
`dependencyBump`. Other schemes can respond differently. Planning recomputes
from original versions on each pass until reasons settle, and fails with
`NonConvergent` on oscillation or pass-limit overflow.

Generated version modules attach `Release.make(version, { dependencies })` with
`kind` and optional `from`/`to`. `ReleaseChangelog.dependencies()` renders them
under "Updated Dependencies" as `name@version`; `{ verbose: true }` appends
`(<kind>: <from> to <to>)` for range edits and `(<kind>)` for edit-free updates
without `from`/`to` (such as preserved-range or rangeless releases).
Preparation refuses stale manifests (`StaleRequirement`), missing manifests for
required edits (`MissingSource`), and unselected explicit dependents
(`MissingSelection`).

## Workspaces and adapters

Three choices stay separate. A workspace registers each package's directory and
adapter. A release group selects which packages release together,
and owns `initial`. The `manifests` globs find dependents that no package registers.
Registering a package never releases it or adopts its manifest version.

`Workspace.discover` finds `.deltafold/package.ts` modules whose default export is a
package model or `definePackage(model, options)`. The directory that holds
`.deltafold` is the package directory, and versions always live in
`.deltafold/versions` with an index. The caller supplies `load`, so module loading
stays at the runtime boundary. `Workspace.make` takes the same data directly.

An `Adapter` creates a `ManifestHandler` and has a `RangeHandler`. Handlers are pure
functions over text. Only `@deltafold/release/npm` knows about `package.json`. A
handler without `setVersion` does not manage versions, so its manifest version is
ignored and the previous version comes from the selection or the sole history head.

A package's `manifest` wins over its `adapter`, which wins over the workspace
`adapter`. An explicit `ranges` on the policy wins over the dependent's `ranges`,
which follow the same order. `Workspace.resolve` returns one range handler that
applies this order as `input.defaultRanges`. Planning passes it to the policy as
`context.defaultRanges` on every pass. The planner takes no workspace, adapter, or
file system.

The snapshot holds the locations and copies of the handler functions that resolution
chose. Preparation uses those, so changing the workspace or an adapter afterwards
does not change which files an approved plan edits. Preparation refuses a different
root. A registration module or glob that changed since discovery makes the snapshot
stale like any other source.

`Workspace.resolve` refuses members that are unregistered or that also set `files`. It
also refuses a group or selected model whose version ids or predecessors differ from
the registered model. The order of the list does not matter. Each package needs its
own manifest file, and a requirement of a registered package cannot name another one.
Files are compared by real path and inode, so links and hard links count as the same
file. The snapshot and the prepared release record which file each manifest path
reached, including manifests that only a glob found. Preparation and apply refuse as
stale when a path leads to another file, and recovery does not restore through it. A format can store several facts in one value, so preparation
reads each edited manifest back. It refuses when the name, privacy, version, or
dependencies differ from the plan. Follow-ups such as lockfile updates are reported, never
run.

## Files, pending inputs, and replacements

Global and package-local pending locations are authoring conveniences; folder
layout is not mandatory. Initial apply consumes all pending changes within the
configured release scope together. Partial consumption of shared inputs is
deferred. Do not introduce a per-package pending-consumption ledger initially.

Generate one file per version, with configurable directory and stable export
name. The file name is the version id verbatim, such as `1.6.0-beta.0.ts`.
Preparation refuses ids that cannot be a plain file name, with path separators
or `:`, for the new version and its previous one (`VersionFileName`).
Generated modules export the version and, when dependencies were updated, its
release metadata; they record no prerelease state. Custom output layouts are
deferred.

Apply also keeps a version index, `index.ts` in the versions directory, in the
same prepared edits as the new version module and the manifest, so the freshness
checks and failure recovery cover it. The index exports, as `versions`, every
version apply generated, in release order; it never lists versions written by
hand, inline, or at adoption. Those stay in the package's handwritten history,
which spreads the index after them once, so later releases need no source edit:

```ts
import { version as initial } from "../.deltafold/versions/1.5.2.ts";
import { versions } from "../.deltafold/versions/index.ts";

export const widgets = Package.make("@acme/widgets", {
	history: History.make({ versions: [initial, ...versions], migrations }),
});
```

Migrations stay in the handwritten module. The index is on for every
registration; `index: false` in `files` or `ReleaseFiles.at` turns it off.
Preparation refuses an index that is not in the generated format
(`InvalidVersionIndex`), members that share a versions directory while keeping
an index (`SharedVersionsDirectory`), and the version id `index`. When a stated
previous version is missing from the history, `UnknownPrevious` names the index
to spread.

Workspace registrations need `files` with a `manifest` path and a `versions`
directory, written by hand or built by `ReleaseFiles.at(dir, { manifest,
versions?, index? })`. `versions` defaults to `.deltafold/versions` inside `dir`.
deltafold never assumes a manifest name. A registration has no separate `dir`,
so a directory and explicit files can never conflict. `ReleaseFiles.resolve` reads
these manifests as npm `package.json`. A workspace replaces `files` and supports
other ecosystems (see [Workspaces and adapters](#workspaces-and-adapters)).

Relative paths in configuration and options resolve against the release config
file's directory, passed to the file layer as `base`; the release CLI will supply
it. Absolute paths are accepted only inside the workspace `root`, and anything
outside is refused with `OutsideWorkspace`, as are drive-relative Windows paths
such as `C:dir`. Manifest edits write version ids as JSON string content. Reports, edits, and requirement
manifests use workspace-relative paths. A `<root>/` prefix for workspace-relative
configuration is future work. Path handling is plain string arithmetic that
treats POSIX and Windows drive paths alike on any host; moving its filesystem
side onto Effect's `Path` service is deferred until the release CLI provides
platform layers.

Build metadata (a `+...` suffix) is refused by `SemVerStrategy` in previous
versions, baselines, and targets, because it does not affect precedence. The
planner, the file layer, and core treat version ids as written; a literal target
that the scheme decodes passes through unchanged.

Lockfile updates are the user's responsibility for now: after apply, run the
package manager's install command so the lockfile matches the edited manifests.
The release CLI is intended to print that command. An opt-in `Lockfile.update`
step, backed by package-manager adapters, may run after apply later.

Copy selected declarations into each
applicable version file, preserving stable change IDs. Shared copies represent
release membership of the same logical change, not newly invented identities.

Preserve authored TypeScript expressions and required imports without evaluating
metadata to reconstruct source. Adjust relative imports while retaining meaning.
Report unsupported relocation instead of silently evaluating or changing code.
This has handwritten-source semantics: imported helpers can evolve, and deep
freezing their behavior is not promised. Planning may still load declarations
so policies can inspect their metadata. Avoid requiring a JSON metadata codec.

Root-level replacement rules select files by globs/exclusions, literal tokens,
and an explicit package whose resolved version supplies the replacement. Targets
can include private packages, docs, examples, and files outside group membership.
Include edits in the plan. Zero files/token matches are allowed and reported.
All release globs (replacements, pending modules, `manifests`) use Effect `Glob`
syntax through `FileSystem.glob`, walked from the workspace root, so the root's
name is never read as a pattern. Include and exclude globs, like manifest and
pending globs, resolve against `base` first. With the config in `release/`, the
files glob `../packages/*/src/**/*.ts` reaches sibling packages, but the
exclusion `**/generated/**` means `release/**/generated/**` and misses them;
write `../packages/*/src/**/generated/**` to exclude within the same scope.
The group configuration example assumes its config file sits at the workspace
root, so `configDirectory` there is the root. Reject conflicting replacements of the same occurrence. Broad regex or semantic
symbol replacement is not required for the initial literal-token implementation.

## Release steps

`steps` on a group is a flat list of inert values. `ReleasePlan.calculate` copies it to
`plan.steps` and runs none of it. `ReleaseFiles.stage(plan, { snapshot })` runs the steps
in declaration order over an in-memory copy of the workspace files. It is a preview: it
writes nothing, and a failed or interrupted run returns no edits.

`ReleaseFiles.apply` does not write staged edits yet. Until it does,
`ReleaseFiles.prepare` refuses a plan that has steps and `stage` refuses one that has
`replacements`, both with `UnsupportedSteps`.

A step runs once, or for each releasing package inside `ReleaseStep.each`, or for one
package inside `ReleaseStep.for`. The `package` option is short for `ReleaseStep.for`
around one step. Scopes do not nest. A step never adds a package to the release.

`Staged` holds the results of every callback, so apply will not need to run them again:

- `changes`: the file before and after all steps, and which steps changed it. A file
  that ends as it began is left out.
- `metadata`: the generated `dependencies` and the fields that steps set, by package.
- `reads`, `globs`, and `files`: what the steps found on disk, for the freshness checks.
  A glob keeps its matches on disk (`matched`) apart from what the step received
  (`selected`), because earlier steps can add and move files.

Steps cannot write to manifests, versions directories, or links to either, and cannot read
outside the workspace. Manifests include those that only the plan names. Staging fails if a
versions directory leads outside the workspace, because a hard link could reach its files
and staging does not list directories there. Once a step edits a file, later steps must use
the same path for it, so a link never shows them old text. That holds for globs too, which
refuse a match that is another path to an edited file. A glob does not list a directory
outside the workspace, and fails unless the step excludes it. New paths, and the
directories in them, cannot differ only in letter case from other new paths or from names
on disk. Text is decoded strictly and keeps its byte order mark. Bytes that are not UTF-8
can be read but not edited.

`files` records the real path of each edited file. For a new file, that is where it would be
created, so apply can tell when a link leads to another directory by then.

A step's type records its scope, what it reads, and the metadata it adds. The group
checks the last two against its `definitions`, including the names of added fields. Its
config keeps the type of each step, so a copied config is checked again. TypeScript cannot
infer the group's types inside nested step callbacks, so a step takes its own `definitions`
to type what it reads. A step declared on its own is typed as scoped unless it is annotated.
Metadata arrays are read-only for every reader, because steps can add frozen ones.

`Replace.since` is not a TypeScript parser, and it assumes source without syntax errors. A
slash can divide or start a regular expression, and in `.tsx` files `<` can compare or open an
element. It follows both readings of each and drops a reading that cannot reach the end of the
file. It stamps a tag only in a doc comment that all remaining readings agree on. In a file
with syntax errors, that can still be the wrong text.

It leaves the whole file when no reading remains, when the file contains U+2028 or U+2029, when
an element's name contains a Unicode escape, or when the file takes more than a fixed amount of
work. In a comment it leaves tags that Markdown could show as code, such as those in fenced or
indented blocks.

Markdown readers disagree on where some examples end. After text with an unclear end,
`Replace.since` leaves every later tag in the comment. Only two kinds of example have a clear
end:

- A fenced block outside lists and quotes, with two identical fences, no other fence between
  them, and no HTML before it. It can open on the line of `/**` or `@example` when it has no
  blank line and no fence follows it.
- An HTML element without attributes, and without blank lines, square brackets, backslashes, or
  other HTML inside. Its end tag is on the line of its start tag or starts a later line. Anywhere
  else, Markdown can read the end tag as text. `<br>`, `<hr>`, `<li>`, and `<p>` need no end tag.
  Any other HTML has an unclear end.

Backticks have narrower rules. A tag stays when an unpaired or escaped backtick before it and
another one after it, in the same paragraph, could make a code span. Such a backtick just before
a block, or inside a `~~~` block, makes the block's end unclear. So does HTML that may be in a
code span. A link's title or address can hold a backtick, so tags stay after a link with more
than a plain address.

A tab or more than three spaces can start or continue an indented code block, so a tag behind them
stays. This counts from the `*`, or from the indentation that all lines share in a comment without
stars. When such a comment has text on its first line, it counts from the start of each line. A tag
behind a tab is still stamped when it is the comment's only text.

Only spaces and tabs make a line blank or can follow a closing fence. Markdown reads other
whitespace, such as U+00A0, as text. In a comment where only some lines start with `*`, a `*` can
be a list item, so all its tags stay.

An unchanged example matters more than a stamped tag, so some real tags stay. Every tag it
leaves is reported as `SkippedTags`.

When apply supports steps, it must also refuse a step that edits a pending change module,
because apply removes those files. `stage` does not know the pending paths.

## Flow and failure behavior

Resolve sources into explicit inputs, validate membership and previous versions,
calculate policy and dependency effects, prepare source/file edits, review, check
freshness, then apply. Plan calculation does not write. Source loading may do I/O;
do not imply policy callbacks or pure planning hide arbitrary network reads.

Explicit previous versions and manifest-backed sources are supported. The source
is separate from version policy. A local manifest is not proof of remote registry
freshness. Do not invent ancestry for an unknown resolved previous version.

`ReleaseFiles.resolve(group, options)` is the manifest-backed source. It reads
each member's `package.json` for previous versions and requirements. The
`dependencies`, `peerDependencies`, `optionalDependencies`, and
`devDependencies` fields map to `prod`, `peer`, `optional`, and `dev` kinds.
The active dependents policy decides which kinds request a release (`dev` is
excluded by default `releaseKinds` unless explicitly included or handled by a
custom policy). Optional `manifests` globs find dependents outside the group,
which are reported as external requirements. Resolution returns the input and a
snapshot of what it read; preparation and apply refuse when any of it changed.

The plan reports versions, selected changes, generated records, dependency edits,
replacement locations/zero matches, pending cleanup, and explanations. Stale
pending files, manifests, or replacement targets cause refusal and replanning;
never recalculate an approved plan silently.

Apply modifies local files only. Preserve release records before consuming
pending inputs. Apply checks each file's expected contents again right before
writing it, and stops without overwriting a file that changed meanwhile
(`ChangedDuringApply`). On failure, it restores files changed by this operation
while they still hold its contents. Any other contents may be another writer's,
so the file is left as it is and reported in `unrestored`. That includes the
failed write's own file when it holds neither its old nor its new contents: a
partial write and an external edit cannot be told apart.
Directories created for new files, such as a fresh versions directory, are kept.
No crash-safe atomicity claim. Prototype safe reruns and interruption boundaries
before prescribing persistence machinery.

Git commits, tags, publishing, and publication metadata are separate explicit
steps. Core migration execution/rollback behavior is not release apply policy.

## Deferred authoring tooling

Custom .change.delta/.version.delta files with filename-derived IDs and a
TypeScript content mapper are wanted, not initial implementation scope. Preserve
the same underlying models and optional ordinary TypeScript path. See
[wanted features](wanted-features.md). Evaluate the TypeScript 7.1 compiler API
for generation and in-memory validation without imposing it on core.

## Prototype findings

`packages/release` is published as `@deltafold/release` (starting at `0.0.1`).
It builds on headless `Change` from the core. Released exports carry their
release `@since` version; unreleased additions carry `@since @next`, which the
version step replaces before publishing.

Interface choices made by the prototype, open to revision:

- An explicit group drift setting takes precedence over a custom strategy's
  `unchanged` result.
- A strategy over another scheme (a build number) plans end to end, including
  downgrade checks with its order.
- A shared calculation without changes produces no versions, whatever its input.
- Generated modules export the version, and release metadata for dependency
  updates. The previous version is imported from its generated module or an
  explicit source.
- The version index lists generated versions only, and apply keeps it with the
  version module and manifest; a second release resolves from the manifest
  without a hand edit once the history spreads the index.
- Source relocation accepts imports followed by exactly one
  `export const name = factory.make("id", ...)`. Dynamic imports, `import.meta`,
  re-exports, further bindings in the same statement, regular expressions and
  division in the declaration, imports between pending modules (however their
  extension is spelled), and name collisions are reported. The scanner reads
  text; it is not a TypeScript parser.

Product gaps that need a decision:

- The release CLI: config discovery, plan and apply commands, the command that
  lists a line's changes for selection, and later `init`. It is a separate pull
  request.
- Packages on different prerelease lines cannot share a calculation; they need
  their own version settings.
