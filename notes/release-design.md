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

Final bump metadata vocabulary is major, minor, patch. Prerelease stage is a
plan-level choice, not a property of individual changes.

## Group configuration and planning

```ts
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
	change: ProjectChange,
	versioning: {
		strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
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
```

`ReleaseGroup.make` takes a stable group ID. The resulting group has the tag
`"ReleaseGroup"` and exposes that ID as `group.id`. A successful plan keeps the
group at `plan.group` and the tag `"ReleasePlan"`. The group can release only
registered packages. Plan input assigns changes to packages, so several
packages can share a change.

For in-memory planning, register packages directly with `packages: [widgets,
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

`ReleaseGroup.plan` builds a group and plans once. Bare members inherit
`versioning.strategy` and share one calculation by default. With
`mode: "independent"`, each member uses its own history. Only shared groups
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
so a directory and explicit files can never conflict. The manifest is a path for
now; manifest adapters (for example `NpmManifest.at` or `CargoManifest.at`) may
replace it when other ecosystems arrive.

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

## Source analysis

`packages/release/src/features/analysis` reads release files with the TypeScript
compiler. It gives generation and preparation the facts they need, writes nothing,
and never runs workspace code. It is internal: no entry point exports it, and
`@deltafold/typescript` is a development dependency until an entry point does.

It looks in the workspace root and in each package the caller passes:

- `.deltafold/changes/**` holds pending changes. A file can contain only imports
  and exported changes.
- `.deltafold/drafts/**` holds drafts. Each file has one `ReleaseDraft.make` call,
  as an exported constant or as the default export.
- The versions directory, `.deltafold/versions` by default, holds version modules
  and the managed `index.ts`. An index can export `versions` alone or with
  `releases`. Releases match versions by binding, so their order does not matter.
  Only the first listed version can lack a release.

A release copies the source of a pending or inline change into each selected
package. A change already in a version module or another durable module stays
there and is imported. For each copy, analysis records the original text, the
imports with their resolved targets, and the global names the text uses, so
generation can rewrite relative specifiers and detect name collisions. It reports a
declaration that cannot move, such as one that uses a local constant or
`import.meta`.

An id is the string passed to the factory. The identity of a change is `verified` only
when compiler symbols lead from the factory to a public `make` or `define` of `Change` or
`ReleaseChange`. The package's manifest must map the import to its public module. Only the
rule that Node selects counts: an exact name, then the pattern with the longest start. A
pattern has one wildcard, which is not empty. The rule must name one file that can load,
whatever its conditions. It can also name the declarations beside that file. The compiler
must read that file or the declarations beside it, because an alias can give another file
the same name. Two names of another package, such as `names/entry.d.ts` and
`names/entry.js`, are not adjacent files, because that package can map each one anywhere.
A rule that blocks the name for any condition proves nothing. A target blocks it when it
is `null`, an empty list, or a path that Node rejects, such as one with `..` in it. An
entry that has only `types` proves nothing either, because nothing loads by it. With two
files, such as a source and its build or two formats, a condition decides which one
loads, and nothing shows that they do the same. The published packages name one file for
each entry. In a workspace that has their source, each entry names two, so its changes are
not verified.

Each import between a change and its id, its factory, or the package that a draft gives it
must also lead to one file:

- For a package, the manifest that Node uses must name that file. It is the importing
  package's own manifest, or the one in the nearest `node_modules`. The directory of the
  file does not show this, because a link can rename a package and a package can export a
  file of another one. Analysis compares the real path of the file itself, because a link
  can lead to the manifest alone. A nearer directory with the name and no manifest also
  stops the search of Node, so it proves nothing. The same is true for a file such as
  `node_modules/names.js`, in a nearer directory or beside a package without `exports`,
  because `require` loads that file first.
- For a name with `#` that leads to a package, that search starts at the manifest with the
  name, and not at the module.
- With `preserveSymlinks`, the compiler searches from the path of a link, and Node searches
  from the real path. For a module behind a link, both must lead to the same file. A
  package that is installed beside only one of them proves nothing.
- For a name in the `paths` of a project, its pattern must have one target, which gives the
  file with its extension. The target can also be the path of a link to the file. This applies
  when any target of the pattern exists. An installed package with that name must lead to the
  same file. Targets start at the config that has the `paths`, which can be a base of the
  project's own config, and they can be absolute.
- For a relative path, no other file can fit it. With `tools.ts` and `tools.js`, the
  compiler can read one and Node can load the other. For a module behind a link, that
  includes a file beside the link that is not in the workspace.
- The draft must show the name of a package in its source. A name that only the type shows
  proves nothing.

If one import can lead elsewhere, analysis does not verify the changes that depend on it,
whatever file it read first. A factory counts only when its own imports go through a
public module, and not when another file shows that the two are the same. With several
`export *`, only the ones that give the factory count. Analysis still reads a draft or a
version index that depends on such an import, and then it verifies no change. A matching
type is not proof, and neither is another function in the same package. Analysis finds a
member in the namespace that its object evaluates to. Any other factory could change the
id, so the consumer must evaluate the change and compare ids before it removes the file.

A name must lead to one value. Analysis follows the exports that exist when the program
runs, so it ignores `export type`. It reports a name that a module declares twice, a
name to which two `export *` give different values, and a name that is used as a value
but exists only as a type or a `declare`. When a module's own export of a name is
broken, an `export *` does not replace it. A copied declaration can read the members of
a workspace namespace, also through a constant, but cannot use the namespace as an
object.

A copied declaration can use a workspace module only if that module still loads after
the release. Analysis follows everything the module imports or requires in the
workspace. It reports `ConsumedImport` when that includes a draft or a pending file,
even if the declaration reads a name from elsewhere. An `import type` or `export type`
loads nothing, so it does not count.

Analysis follows the files that load at run time, which the compiler does not always
find:

- For declarations, it reads the compiled file beside them, and every target that the
  package's manifest gives the specifier.
- A target in `exports` or `imports` needs its extension, as in Node. A compiled target can
  stand for the source beside it. Only `main` can leave out the extension or name a directory.
- It finds the file that a `require` in a TypeScript module names. For a directory, that
  is the `main` of its manifest and also its index.
- It reads the imports of a file that no loaded project includes from its text.
- A path in any other string could reach a loader with another base directory. Analysis
  follows the file that the path names from the module, and each workspace file whose path
  ends the same way. For a directory, that is the entry in its manifest, and the evidence has
  the `main` that selects it. An entry whose file does not exist counts as missing. The string
  can also be a name that a manifest maps, such as `#tools/run` in a constant.
- It reports a missing file only for what the module loads itself. That includes a string or a
  constant that the module gives to another name for its `require`, to a `createRequire` that
  starts at the module, to `import()`, or to a function that passes its first parameter to one
  of these. Such a path must lead to a file from the module, also when it is a directory such
  as `"."`. A file elsewhere with the same name does not count, unless the loader could start
  in another directory. For a condition, only the values that it can give count.
- When such a loader gets a value that analysis cannot reduce to fixed strings, any path
  in the module could be that value. Examples are a value from a loop, a lookup, or a
  callback such as `paths.map(require)`, also when the loader is made there or passed as
  `load.bind(null)`. Analysis then treats each relative path in the module, each directory
  such as `"."`, and each name that a manifest maps as if the module loads it. The file
  must exist, and so must everything that it loads. The name of an installed package does
  not count there, unless a manifest maps another name to it, because any word could be
  one. A string that the code joins to another with `+`, a template with a value in it,
  and what a method such as `split` searches for do not count.
- For a file in a loaded project, the compiler tells which loader and which constant a call
  uses. For any other file, analysis reads this from the text. It knows only the common forms
  of a call, and two scopes that use one name can mislead it.
- A path such as `./file.js` can name a compiled file whose source is `file.ts`, and also a
  directory. When the exact file does not exist, analysis follows both. A path that ends in a
  slash, such as `./dist/`, leads only to the directory, also when `dist.js` exists. After a
  last backslash, Node on Windows also looks for `dist.js`, so analysis then follows both. It
  does so for any string outside an import, because `join(root, "dist/")` ends in a backslash
  there. A `main` that points back to its own directory, such as `"."`, leads to both too. A
  `main` such as `bin/run` leads to `bin/run.js` only when no file is named exactly `bin/run`.
  An empty `main` counts as none, and then only a file such as `index.js` in the directory loads.
  When `main` leads to a directory, Node takes its index and does not read its manifest.
- A helper that names a draft or a pending file in such a string is reported too.
- It compares real paths, so a link to a pending file or a draft counts as that file. A
  linked module can load relative to its own path or to its real path. For a package in
  `node_modules`, its own path counts only when a project sets `preserveSymlinks`. The
  evidence has the text of the workspace file, whichever path the compiler reads it by.
  The checks of its values and of its names also treat it as a workspace file. When the
  compiler keeps the path of a link, a loader in the module starts there too, also when an
  alias or the config leads to the module. A linked helper is reported when its real path
  does not find a package, a relative import, a name with `#`, or its package's own name that
  the link does.
- Declarations in another package, such as `@types/names`, show nothing about the code. When
  the compiler finds only those, the package itself must be installed. A `declare module` in
  any other package than its own `@types` can describe a module of another runtime, so
  analysis does not report that name.
- An import can add a query or a fragment to a path, such as `./a.ts?rev=1`. When no file has
  the whole name, analysis looks for the file without them. That also applies to a target in
  `exports` or `imports`, and to an import that only a `declare module` describes. A manifest
  can have a rule for the name with its query. Node then uses no other rule, so every file of
  that rule must exist, also when the name without the query leads to a file. A bundler can
  drop the query before it looks for a rule, so analysis also checks the rule for the name
  without it, and can report a file that Node does not need. The two can load different
  files: with `"./*": "./*.js"`, `lib/entry?raw` is `entry` in Node and `entry.js` in a
  bundler. A declaration then depends on both, but analysis does not report `entry` when it
  is missing. A `declare module` for the name does not change that for an installed package,
  also when the declaration is in another installed package. In that case, analysis does
  not report a rule that blocks only the name without the query, because Node loads the
  whole name. An edit of either rule in a manifest makes the evidence stale, also when the
  package is installed.
- A name with `#` follows the `imports` of the nearest manifest above the module. When that
  names a package, analysis looks for it from the manifest, as Node does.
- Analysis does not know which condition of `exports` or `imports` applies, and Node does
  not try another target when one is missing. So a copied declaration needs every file and
  every package that the selected rule names. Only a source can stand for a missing file:
  a TypeScript file under a condition that is not a known runtime condition, with the same
  path below the first directory, such as `src/a.ts` for `dist/a.js`. A `null` target
  blocks the name. Analysis does not report a rule that has no target for the way the
  module loads it, such as `import` alone for a `require`. When a project maps the name
  with `paths`, the manifest decides unless the compiler found the file where its selected
  pattern puts it.
- A string in JSON that a module loads counts as a string of that module, because the
  module can give it to a loader. That includes keys, and JSON that other JSON names. The
  JSON counts also when the compiler reads declarations in its place. A path can have
  backslashes, as on Windows. The values that are patterns, declaration files, or the name
  of the package itself do not have to lead to a file. A path in a key of a `package.json`
  or in a longer string, such as a command, is followed when it leads to a file. An edit of
  any JSON that the module can load makes the analysis stale.
- Every use of Node's `createRequire` in a helper, or in workspace code that the helper can
  load, must show that the loader starts at the module that makes it. That is a call with
  `import.meta.url`, `import.meta.filename`, or `__filename`, or with `fileURLToPath` of the
  URL or `pathToFileURL` of a path. `pathToFileURL(import.meta.url)` gives another file, so it
  is reported. The location and the function can each be in a constant, and an import can
  rename the function. A `URL` object can change, so a constant with one counts only when
  nothing but the `createRequire` of Node uses it. Reading `base.href` or a call of
  `fileURLToPath(base)` is already another use. `import.meta` counts when the module only reads
  its members.
- The same holds for the whole module `node:module`, because code can compute the name
  `createRequire`. The file may only read members from a fixed list, such as
  `builtinModules` and `isBuiltin`, also through a constant, a pattern, or `default`. Analysis
  reports `tools[key]`, `tools.Module.prototype`, `new Module(name)`,
  `import("node:module").then(...)`, an export of the module, and code that passes the module
  to a function.
- A string with the name of that module must be in an import, in a load, or in a comparison.
  Any other place, such as `const name = "module"`, is reported when the file also has a
  loader that can get more than fixed strings.
- A function of `node:url` counts only while the file does no more with the module than read
  its members, so `url.pathToFileURL = other` is reported. A module from
  `process.getBuiltinModule` counts only when the file does nothing else with that function
  and reads only members of `process`.
- Analysis reports any other use with
  `UnresolvedBinding` and names the module. Examples are a call with
  `new URL("../config/", import.meta.url)` or `process.cwd()`, `createRequire.bind(null)`, and
  an export of the function. Such a loader finds paths, `#` names, and packages from another
  directory, so analysis cannot tell what the helper needs. This also rejects helpers that
  work. To fix one, import the file directly, or use `createRequire(import.meta.url)` with
  paths from that module. The rule does not apply to code that no copied declaration needs.
  Such code can still keep a pending file, as described below.
- The compiler tells which `createRequire` a loaded project uses, so a local function or an
  import from another module with that name does not count. In any other file, analysis splits
  the text into tokens. It accepts only whole statements and calls in the plain forms above
  and reports a file where something else is left of the function, the module, or a changed
  location. So it reports `tools["createRequire"](import.meta.url)`. It also reports another
  function with the name `createRequire` when the file uses `node:module` too. A type after a
  value can only be a name, such as `as string`.
- Without a parser, analysis cannot always tell code from other text. That is so in JSX, and
  for a slash after `}` when the line has another slash. Then it reports a file that names
  `createRequire` or `node:module`, and treats what the file's own loaders get as unknown.
- JSON also counts when a string of the module leads to it from one of the places that the
  search for references below uses, as in `join(root, "config", "settings.json")`. The string
  can have a space, and it can leave out `.json`. A single word such as `"settings"` counts
  without `.json` only when code adds it to a path, or when analysis cannot read everything
  that the module's loader gets. Any fixed name, such as `"#my settings"`, counts when a
  manifest leads it to JSON.

A `require` can name another package. Analysis looks for it in this order:

1. A module of Node, with or without `node:`, loads nothing from the workspace.
2. The nearest manifest above the module can have that name and `exports`. Then it decides,
   also when it blocks the name and a copy is installed.
3. The nearest `node_modules` directory above the module can hold the package, also without
   a manifest. A link can put the package, its manifest, or one of its files elsewhere, so
   analysis follows each file to its real path. It reads the files that are in the
   workspace, also in a hidden directory or under another name. The other files are
   installed, and analysis does not read them, unless the manifest has the same text as one
   in the workspace. Then the package is a copy, and analysis follows the workspace package.
   When `main` leads nowhere, the index of the package loads. Without `exports`, a file
   beside the directory, such as `node_modules/jobs.js` or `node_modules/jobs.json`, can
   load instead. It can also be there without a directory.
4. Without an installed package, analysis follows each workspace package that has the
   name, whether or not the caller passed it.

It reports a link that cannot be followed. It also reports a name for which the manifest has
no entry, only types, or a target that blocks it, in the workspace and in an installed
package.

It reports `UnresolvedBinding` when it cannot find the file. Build a package before
analysis if its source is not among its export targets. A package that is neither
installed nor in the workspace is also reported, except in a file read as text, where it
is often optional.

A draft consumes a pending file only when all of these are true:

- Every draft and version module was read in full, and every index is valid.
- The file has no issues, and the draft assigns every change in it.
- The draft assigns those changes only to packages that the caller passed.
- No other draft uses the file, and nothing else in the workspace could lead to it.
- Nothing but the release itself uses the draft, which the release removes.
- Every change in the file has a verified identity.

Analysis does not follow what a program does with a path. Instead, it searches the
workspace for every fixed path that could lead to a pending file or a draft. A path from
any directory ends with the same names, so `load("./changes/a.ts")` could name
`.deltafold/changes/a.ts`, whatever `load` does. Such a file is kept with the reason
`mentioned`, and the reason names the file that contains the string. When it is the draft
that something else uses, the reason is `draft-in-use` for each pending file. Remove that use
before the release.

Analysis fails when it cannot list a directory that can hold a draft, a pending file, or a
version index, because the only draft could be there. `changedPaths` fails then too.

The search follows these rules:

- It reads the code files and the `.json` files of the workspace, also in `.deltafold`
  directories. It skips `node_modules`, other hidden directories, and linked directories. It
  runs only when there is a pending file or a draft.
- A path in a value or a key of any `.json` file counts like a string in code, whether or not
  analysis knows what loads the file. That includes a name that a wildcard in a manifest maps,
  and a command such as `node launch`. Such a name can also be an argument of the command. A
  word in a longer sentence does not count. So a report that nobody loads, such as
  `coverage/files.json`, keeps a pending file that it names. The result names the report. Put
  such reports in a hidden directory, or delete them before the release. A copied declaration
  still depends only on the JSON that its helpers can load.
- A loader that `createRequire` makes can start in another directory, as in
  `createRequire(new URL("../config/", import.meta.url))`. So in a module that names
  `createRequire` or `node:module`, also with escapes, each name can also load from every
  directory in the workspace that a fixed path leads to. The path can be in the module or in
  JSON that it loads, and can start at the module or at another of these directories. A name
  can also lead to a file, such as the `main` of a directory or the target of a package name.
  The directory of that file then counts too. A linked directory counts with its own path and
  its real path, because `..` leads to another place from each. When more than 16 links lead
  to one directory, as a circular link does, the search is incomplete.
- A name that a manifest maps can be an argument of a command in code, in JSON, in a script of
  a `package.json`, or in a config, as in `node --require=#tools/run index.js`. Analysis then
  follows the file, also when a wildcard leads to a hidden directory or to a name without an
  extension. A private name can lead to the name of a package, whose manifest maps it again,
  but not to another private name. As in Node, a wildcard takes the name with its query, so
  `acme/tools/a?raw` leads to `bin/tool-a` through `./bin/tool-*.js`. The part after the name
  of the package can have a space. Analysis looks for the name from the directory of the file,
  from each package around it, and from the root, because a command can run in any of them. The
  name of a package alone counts too, as in `node -r setup`, also when only a file beside the
  packages has it, such as `node_modules/setup.js`. `require` takes any name, so
  `node_modules/setup%local` counts too. In a string with other words, it
  needs a program that runs code or a flag that loads a package, such as `--import`. A copied
  declaration also depends on the files that the commands of its helpers lead to in this way.
  The bare name of an installed package makes it depend on the manifest of the package only
  when the helper has such a flag, because the name can also be an ordinary word.
- It then follows the imports, and the fixed paths that a loader could get, to code in the
  skipped directories. That code can require a pending file too. Code that nothing leads to
  stays unread.
- Node also runs a file such as `bin/run`, whose name does not end like code. Analysis reads
  such a file when an import, a string, or a manifest leads to it. The path can start at the
  directory of the file that names it, at a package around that file, or at the root. When
  something loads that file through a link, the path can start at either place. It can be one
  name, such as `"bin": "run"`, and can have backslashes. When the path is a link to a pending
  file or a draft, that file stays. A path through a link or a hidden directory can also
  leave out an extension or name a directory, and a directory can have a name such as
  `plugin.d.ts`. Analysis does not read other formats, such as CSS, Markdown, and images,
  because their text can have an example of an import.
- In a command, a name such as `run` counts as such a file only beside a program that runs
  code, as in `node run`. A name with a slash always counts. Analysis also joins the strings
  at the end of a call, as in `join(root, "bin", "run")`, and leaves out `.` and `name/..`
  as Node does. When code computes the start of a path, as in `${root}/../run`, the rest can
  start at any of these directories. When more than one of the strings starts like `./a`,
  they can be separate paths. The search below every directory, described below, then leaves
  out the joined path.
- A copied declaration also depends on the files that the strings of its helpers name in
  these ways. When a helper computes a path for a loader, such a file must be able to load.
  The path can then leave out an extension or name a directory at each of these places, as
  in `join(process.cwd(), "bin/worker")`. This is the same for JSON and for a loader from
  another module, and it includes the manifest entry that selects the file.
- An absolute path or a `file:` URL to a place in the workspace counts as the path from the
  root. It must start with the real path of the root.
- A loader is a `require` that code passes on, a `createRequire`, or an `import()` of a
  value. It can start in another directory than the module that calls it. When code or a
  manifest names a path with a hidden directory, such as `./.private/use.cjs`, analysis
  looks for that path below every directory. A loader can also start at such a path. The
  path can be in a manifest, and the module that makes the loader can be in another
  directory, so analysis takes the path from the directory of every module that it reads. A
  linked module counts with its own path and its real path. A loader can start at any module
  in a hidden directory too. Analysis tries each relative path from these places, and a
  directory such as `"."`. The path can be in a constant and can lack an extension, also in
  a command such as `node .private/use`. A copied declaration also depends on the files that
  this search finds for its helpers. When the `main` of a hidden directory is a pending file
  or a draft, its manifest counts as the file that names it.
- On a disk that ignores letter case, `./.private/USE` leads to `.private/use.js` and to
  `.private/Use.JS`. Analysis decodes a URL escape before it compares the case, also in the
  directory where a loader starts.
- Only a lowercase `.d.ts` marks a declaration file, as in the compiler. On such a disk, an
  import of `demo.d.ts` can lead to the source `demo.D.ts`, so analysis uses the name on disk.
  A directory can have such a name too, and then its entry loads.
- An import that resolves counts only for the file it loads. So does `require`, unless the
  module could give that name another meaning.
- An import that does not resolve counts when it ends with the name of the file. In a loaded
  project, an unresolved alias counts for every pending file and draft. A name with `#` is
  resolved when the manifest leads it to a file and no `paths` pattern matches it.
- A single name needs `./` or the exact extension. `"next"` and `"next.js"` do not name
  `next.ts`. The name `index` alone counts only in a module that has a loader.
- A path that fits no workspace file could go through a link, so a relative path or an
  argument then counts by its last name.
- In a command, a quoted or escaped argument is one path, also with a space and inside
  another command. A name can have a comma or an equals sign, as in `node .private,ci/run`,
  so the whole word counts beside its parts. A string without a space can be a command or a
  flag too, such as `--import=./a.ts`. Without a shell, a string is one argument, so in
  `--import=./a b.ts` the path also counts with its space. Variables and globs are not
  expanded. In a string of a code file, a command names a pending file or a draft only with a
  path that has a separator or a hidden directory. Without an extension, any other path must
  also have a directory, because `./a` in a sentence is often no path.
- A string can have escapes, and a template can have several lines. Analysis decodes the
  escapes and reads each line. A backslash at the end of a line continues the string, also
  in the argument of a `require`. Analysis does not know which backtick opens a template,
  so it also reads the code between two templates.
- A path in a manifest starts at the directory of the manifest. A manifest that names a
  pending file keeps it, because the name can hide the path from its users.
- A wildcard in the `exports` or `imports` of a package can give a file another name. For
  `"./changes/*": "./.deltafold/changes/fix-*.cts"`, the string `acme/changes/http` counts as
  `fix-http.cts`. In a config, such a wildcard keeps each file that it matches. A plain
  wildcard such as `changes/*` keeps the name, so it does not count.
- A missing file is normal, because most strings are not paths. If a file or a directory
  exists but cannot be read, a directory cannot be listed, or a matched file is a link,
  the search is incomplete. An asset such as an image has no code, so it can be
  unreadable, unless a link gives it the name of code, JSON, or a manifest. The search is
  also incomplete when more than 16 paths through links lead to one file, as a circular
  link does, and when it would look for hidden directories, or for paths from them, more
  than 100,000 times. Analysis reports `UnreadWorkspace` and keeps every pending file. For
  the last case, the message names the limit and the path where the search stopped.

An analysis reads each file once for the search, and so does `changedPaths`. In this
repository, that is about 570 files, and this search alone takes a little under two minutes in
local runs.
That does not include the rest of an analysis, and `changedPaths` runs another whole analysis.
The tests of this package hold thousands of paths, which take most of that time.
A large JSON file adds to each analysis: about four seconds for a `package-lock.json` of 2 MB,
and about three for a report of 4.5 MB. When a loader from `createRequire` loads that
`package-lock.json`, analysis takes about 14 seconds.

It keeps some files without need. A string counts even if no loader gets it, such as a
path in a test, in a comment, or in a link such as `"./next"`. A built file can repeat a
string of its source. An import counts by its name when it is between two templates. For
the same reason, analysis can report a path that is only text, or something missing from
the file that it names, when the module also gives its loader a value that analysis cannot
read.

Discovery has limits:

- The caller must pass every package that can hold drafts, including those of
  other release groups. Analysis does not find a draft anywhere else.
- A missing file can go unreported when its path reaches a loader in another way, such as in a
  constant from another module, or when code joins the path from parts.
- A path that a program computes goes unnoticed, such as a directory listing, a glob, or a
  name inside a template. So does a path in a file that is not code or JSON, such as a
  workflow, or a shell script that nothing names.
- A command can go unnoticed when it changes to a hidden directory first, such as
  `cd .private && node ./use.js`. The same is true when it changes to any other directory and
  then names a file such as `run` from there.
- A loader from another module goes unnoticed when it gets only `./index` or `.`, or a path
  through a link that hides the name. The same is true for a file such as `bin/run`
  or `data.json` that the path names only from the directory of the loader, or from one that
  code computes. It is also true when it reaches code in a hidden directory through a link,
  by the name of a package, or by a name that only the `imports` of the loader's package maps.
- When a helper needs a package that is installed above the workspace root, an edit of that
  package's manifest goes unnoticed.
- The code of an installed package is not read. Analysis trusts that a published declaration
  describes the file beside it, and that `deltafold` and `@deltafold/release` are the real
  packages.
- Identity assumes that the program is loaded as Node or the project's config describes. A
  bundler alias, a loader hook, or an import map can lead an import elsewhere, so the
  consumer must evaluate the change before it removes the file.
- Outside the loaded projects, an alias that hides the name of the file is found only where a
  manifest or a code file spells the path.
- If only the `--preserve-symlinks` option of Node, and no config, makes a package load
  relative to its link, that goes unnoticed.
- The search by package name skips hidden directories. A package that is not installed and
  is in one counts as missing.
- A link that leaves the workspace leads to an installed package.
- Hidden files and directories inside these directories are skipped.
- A release file that no `tsconfig.json` includes does not get the options of nearby
  configs. An alias from `paths` is then unresolved, and analysis reports the
  declaration that uses it. Use relative imports, or name `.deltafold` in the
  config's `include`, because `**/*` skips directories that start with a dot.
- In a module that no config includes, an unresolved name could be an alias, unless it
  names a package or a module of Node.

The evidence holds the exact text of each file that analysis relied on, with any byte
order mark. That includes each module that a name passes through, also by `export *`,
and each workspace module that a copied import loads. An edit to any of them makes the
evidence stale. It also holds every path that the patterns matched, and the importers of
each pending file and draft, with the files that mention them.

The evidence also records where each specifier in these modules leads. A new file, a
moved link, or an edited manifest can redirect one without a change to the module. For a
module that loads at run time, the evidence also has the manifest entries that apply to the
specifier, with their names and with their conditions in order. That includes the entry of
an installed package. It has the same for each import that identity depends on, and it notes
where a package could be installed that would load instead. An edit of such an entry makes
the evidence stale even when the same files could load. An edit of any other field of an
installed manifest does not. The code of an installed package is not compared, but a new
result because of it makes the evidence stale.

`changedPaths` compares the evidence with the workspace and also finds new and removed
drafts. If these match and analysis read a release file, it runs the whole analysis again
on a new compiler snapshot, with the same packages. It compares, in this order:

1. The exact input again, because a file can change after the first comparison.
2. What leads to each pending file and draft, and where the recorded specifiers lead.
3. The result for each file: changes with their identity, assignments, completeness,
   indexes, issues, and uncertain files.
4. Which files and manifests the two analyses used.

The first of these with a difference gives the paths. The third gives the files with
another result when nothing names the cause. An unrelated edit does not make the evidence
stale. If the new analysis fails, nothing confirms the evidence: do not write or remove
files. This comparison costs about as much as an analysis. It cannot find a reference that
both analyses miss, so the limits above apply to it too.

Read files through `TypeScript.Workspace` for this comparison, because it keeps the
byte order mark. Analysis fails if a file changes while it runs.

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
