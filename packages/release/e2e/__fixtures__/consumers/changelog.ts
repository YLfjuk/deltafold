import { ReleaseChange } from "@deltafold/release";
import type { DependencyMetadata } from "@deltafold/release";
import { ReleaseChangelog } from "@deltafold/release/changelog";
import { Change, Definitions, History, Package, Release, Version } from "deltafold";
import { Changelog, Document } from "deltafold/changelog";
import { Command } from "deltafold/cli";

type Area = { readonly area: "api" | "docs" };
type ProjectMetadata = DependencyMetadata & { readonly date?: string };

const baseline = Version.make("1.0.0", { changes: [] });
const next = Version.make("1.1.0", { previous: baseline, changes: [] });
const widgets = Package.make("@acme/widgets", {
	history: History.make({ versions: [baseline, next], migrations: [] }),
});
const ProjectChange = ReleaseChange.define<Area>();
const ProjectRelease = Release.define<ProjectMetadata>();
const definitions = Definitions.make({ change: ProjectChange, release: ProjectRelease });
const plain = { change: ProjectChange, release: ProjectRelease };

export const docs = Changelog.section("docs", {
	definitions,
	title: "Documentation",
	select: (change) => change.metadata.area === "docs",
});
const released = Document.Plugin.make<{ readonly date?: string }>("date", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) =>
		metadata.date === undefined ? null : Document.Paragraph(metadata.date),
});

export const changelog = Changelog.make({
	definitions: plain,
	sections: [
		docs,
		Changelog.section("api", {
			definitions: plain,
			title: "API",
			select: ({ metadata }) => metadata.area === "api" && metadata.bump !== "patch",
		}),
		Changelog.section("other-area", {
			title: "Other",
			select: (change) => change.metadata.area === "other",
		}),
		...ReleaseChangelog.bySignificance,
	],
	plugins: [ReleaseChangelog.dependencies(), released],
	missingMetadata: ({ version }) => (version.id === "1.0.0" ? { date: "2025" } : undefined),
});
export const annotated: Changelog.Changelog<ProjectMetadata, Area & ReleaseChange.Metadata> =
	changelog;
export const history = changelog.history(widgets, {
	releases: [
		ProjectRelease.make(baseline, { date: "2025-01-01" }),
		Release.make(next, { dependencies: [{ dependency: "a", kind: "prod", version: "1.0.0" }] }),
	],
});
export const command = Command.make(widgets, {
	changelog,
	releases: [ProjectRelease.make(next, {})],
});

export const changeOnly = Changelog.make({
	definitions: { change: ProjectChange },
	sections: [docs],
	plugins: [ReleaseChangelog.dependencies()],
});
export const releaseOnly: Changelog.Changelog<ProjectMetadata> = Changelog.make({
	definitions: { release: ProjectRelease },
	sections: ReleaseChangelog.bySignificance,
});
export const explicit: Changelog.Changelog<DependencyMetadata> = Changelog.make<DependencyMetadata>(
	{
		sections: ReleaseChangelog.bySignificance,
		plugins: [ReleaseChangelog.dependencies()],
	},
);
export const sections: ReadonlyArray<Changelog.SectionDefinition> = ReleaseChangelog.bySignificance;

// @ts-expect-error `dependencies` lists records.
changeOnly.release(widgets, Release.make(next, { dependencies: "invalid" }));
// @ts-expect-error `dependencies` lists records.
changelog.release(widgets, Release.make(next, { dependencies: "invalid" }));
// @ts-expect-error a typed section needs a changelog with matching definitions.
Changelog.make({ definitions: { release: ProjectRelease }, sections: [docs] });
Changelog.make({
	definitions: { change: Change.define<{ readonly area: string }>() },
	// @ts-expect-error the changelog's areas are wider than the ones the section reads.
	sections: [docs],
});
Changelog.make({
	definitions: { release: Release.define<{ readonly dependencies: string }>() },
	// @ts-expect-error the plugin reads dependency records.
	plugins: [ReleaseChangelog.dependencies()],
});
Changelog.section("typo", {
	definitions,
	title: "Typo",
	// @ts-expect-error "guides" is not a declared area.
	select: (change) => change.metadata.area === "guides",
});
// @ts-expect-error definitions without known metadata types cannot type a changelog.
Changelog.make({ definitions: definitions as Definitions.Any });
// @ts-expect-error the fallback returns the defined release metadata.
Changelog.make({ definitions, missingMetadata: () => ({ date: 2025 }) });

type Optional = { readonly area?: string };

const optional = Changelog.section("optional", {
	definitions: { change: Change.define<Optional>() },
	title: "Optional",
	select: ({ metadata }) => metadata.area?.trim() === "api",
});
const untagged = Change.make("untagged")`No metadata.`;
const typed = Changelog.make({ definitions, sections: [docs, optional] });

export const unreleased = typed.change([
	ProjectChange.make("guide", { area: "docs", bump: "patch" })`Add a guide.`,
]);
export const untyped = Changelog.make().change([untagged]);
export const typedCommand = Command.make(widgets, {
	changelog: Changelog.make({ definitions, sections: [docs, optional] }),
	releases: [],
});

// @ts-expect-error the definition requires an area and a bump.
typed.change(untagged);
// @ts-expect-error the definition requires an area and a bump.
typed.change([untagged]);
// @ts-expect-error optional fields need matching definitions too.
Changelog.make({ sections: [optional] });
// @ts-expect-error a release definition says nothing about changes.
Changelog.make({ definitions: { release: ProjectRelease }, sections: [optional] });
// @ts-expect-error the changelog type declares no `area`.
export const widened: Changelog.Changelog<unknown> = Changelog.make({
	definitions: { change: Change.define<Optional>() },
});
export const relaxed = Command.make(widgets, {
	// @ts-expect-error a command does not relax which sections a changelog accepts.
	changelog: Changelog.make({ sections: [docs] }),
	releases: [],
});
export const inline = Command.make(widgets, {
	changelog: Changelog.make({
		sections: [
			Changelog.section("inline", {
				title: "Inline",
				// @ts-expect-error fields are unknown without definitions.
				select: (change) => change.metadata.area.trim() === "api",
			}),
		],
	}),
	releases: [],
});

interface Indexed extends Change.Metadata {
	readonly area: string;
	readonly team?: string;
}

const indexed = { change: Change.define<Indexed>() };
const team = Changelog.section("team", {
	definitions: indexed,
	title: "Team",
	select: ({ metadata }) => metadata.area.trim() === "api" && metadata.team?.trim() === "core",
});
const area = Changelog.section("area", {
	definitions: { change: Change.define<{ readonly area: string }>() },
	title: "Area",
	select: ({ metadata }) => metadata.area.trim() === "api",
});
const literal = {
	_tag: "ChangelogSection",
	id: "literal",
	title: "Literal",
	select: ({ metadata }) => metadata.area?.trim() === "api",
} satisfies Changelog.SectionDefinition<Optional>;
const indexedLog = Changelog.make({
	definitions: indexed,
	sections: [team, area, optional, literal, ...ReleaseChangelog.bySignificance],
});

export const indexedDraft = indexedLog.change(
	indexed.change.make("indexed", { area: "api", extra: 1 })`Add a field.`,
);

// @ts-expect-error the definition requires an area.
indexedLog.change(untagged);
// @ts-expect-error the definition requires an area.
indexedLog.change([untagged]);
// @ts-expect-error `team` is a string.
indexedLog.change(Change.make("numeric", { area: "api", team: 2 })`Numeric.`);
// @ts-expect-error the changelog declares no named fields.
Changelog.make({ sections: [team] });
// @ts-expect-error a release definition says nothing about changes.
Changelog.make({ definitions: { release: ProjectRelease }, sections: [team] });
// @ts-expect-error a section written as an object is checked like any other.
Changelog.make({ sections: [literal] });
Changelog.make({
	definitions: { change: Change.define<Record<string, number>>() },
	// @ts-expect-error the changelog's fields are numbers.
	sections: [optional],
});

type Current = { readonly kind: "current"; readonly area: string };
type Legacy = { readonly kind: "legacy"; readonly severity: number };

export const variants = Changelog.make({
	definitions: { change: Change.define<Current>() },
	sections: [
		Changelog.section("variants", {
			definitions: { change: Change.define<Current | Legacy>() },
			title: "Variants",
			select: ({ metadata }) =>
				metadata.kind === "current" ? metadata.area === "api" : metadata.severity > 1,
		}),
	],
});

export const reused = Changelog.section("reused", {
	definitions: { change: Change.define<{ readonly area: string }>() },
	title: "Reused",
	select: optional.select,
});
export const spread = { ...optional, title: "Spread" };
export const selector = optional.select;
export const untypedSpread = { ...ReleaseChangelog.bySignificance[0], title: "Spread" };

Changelog.section("reused", {
	title: "Reused",
	// @ts-expect-error a reused selector keeps the fields it reads.
	select: optional.select,
});
Changelog.section("reused", {
	definitions: { change: Change.define<Record<string, number>>() },
	title: "Reused",
	// @ts-expect-error the definition's fields are numbers.
	select: optional.select,
});

type Dated = { readonly date: string };
type Hashed = Dated & { readonly hash?: string };

const optionalLog = Changelog.make({
	definitions: { change: Change.define<Optional>() },
	sections: [optional],
});
const numeric = Change.define<Record<string, number>>().make("numeric", { area: 2 })`Numeric.`;
const numbers: Record<string, number> = { dependencies: 2, hash: 2 };
const dateRelease = { release: Release.define<Dated>() };
const hashRelease = { release: Release.define<Hashed>() };
const dependencyRelease = { release: Release.define<DependencyMetadata>() };
const date = Document.Plugin.make<Dated>("date", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata.date),
});
const hash = Document.Plugin.make<Hashed>("hash", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata.hash?.trim() ?? metadata.date),
});
const sharedPlugins = [date];

export const optionalDraft = optionalLog.change([
	untagged,
	ProjectChange.make("area", { area: "api", bump: "patch" })`Area.`,
]);
export const change = optionalLog.change;
export const checked = Changelog.make({
	definitions: hashRelease,
	plugins: [...sharedPlugins, hash],
	missingMetadata: ({ version }) => ({ date: version.id }),
});
export const dependencyFallback = Changelog.make({
	definitions: dependencyRelease,
	plugins: [ReleaseChangelog.dependencies()],
	missingMetadata: () => ({}),
});
export const explicitPlugins = Changelog.make<Dated>({ plugins: [date, hash] });
export const explicitDefinitions = Changelog.make<Dated>({
	definitions: dateRelease,
	plugins: [date, hash],
});
export const inferredPlugins = Changelog.make({ plugins: [date, hash] });
export const generic = <M extends Dated>(release: Release.Definition<M>) =>
	Changelog.make({ definitions: { release }, plugins: [date] });
export const explicitGeneric = <M extends Dated>(release: Release.Definition<M>) =>
	Changelog.make<M>({ definitions: { release }, plugins: [hash] });
export const fromOptions = <M>(options: Changelog.Options<M>) => Changelog.make(options);

// @ts-expect-error `area` is a string.
optionalLog.change(numeric);
// @ts-expect-error `area` is a string.
optionalLog.change([numeric]);
// @ts-expect-error a valid change does not hide an invalid one.
optionalLog.change([untagged, numeric]);
Changelog.make({
	definitions: dateRelease,
	// @ts-expect-error the definition declares no `hash`.
	plugins: [hash],
	missingMetadata: () => ({ date: "today", hash: 2 }),
});
Changelog.make({
	definitions: { release: Release.define<Record<string, number>>() },
	// @ts-expect-error the definition's fields are numbers.
	plugins: [ReleaseChangelog.dependencies()],
});
Changelog.make({
	definitions: dependencyRelease,
	plugins: [ReleaseChangelog.dependencies()],
	// @ts-expect-error `dependencies` lists records.
	missingMetadata: () => numbers,
});
export const genericOptional = <M extends Dated>(release: Release.Definition<M>) =>
	// @ts-expect-error optional fields cannot be compared while `M` is generic.
	Changelog.make({ definitions: { release }, plugins: [hash] });

type Variant =
	| { readonly kind: 1; readonly area?: string }
	| { readonly kind: 2; readonly count?: number };

declare const flag: boolean;
declare const first: { readonly kind: 1 } & Record<string, number>;
declare const second: { readonly kind: 2 } & Record<string, number>;
const text = Change.define<Record<string, string>>().make("text", { area: "api" })`Text.`;
const variantDefinitions = {
	change: Change.define<Variant>(),
	release: Release.define<Variant>(),
};
const variantLog = Changelog.make({ definitions: variantDefinitions });
const maybeHash = Document.Plugin.make<Hashed | undefined>("maybe-hash", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata?.hash?.trim() ?? "none"),
});
const untypedLog = Changelog.make();
const datedLog = Changelog.make<Dated>();

export const forwardOne = <D extends Change.Any>(draft: D) => ({
	draft,
	document: untypedLog.change(draft),
});
export const forwardMany = <D extends ReadonlyArray<Change.Any>>(drafts: D) => ({
	drafts,
	document: untypedLog.change(drafts),
});
export const forwardEither = <D extends Change.Any | ReadonlyArray<Change.Any>>(drafts: D) => ({
	drafts,
	document: datedLog.change(drafts),
});
export const eitherDraft = optionalLog.change(flag ? text : [untagged]);
export const secondVariant = variantLog.change(Change.make("second", second)`Second.`);
export const maybeChecked = Changelog.make({
	definitions: { release: Release.define<Hashed | undefined>() },
	plugins: [maybeHash],
	missingMetadata: ({ version }) => (version.id === "1.0.0" ? { date: "today" } : undefined),
});

const optionalPlugins = flag ? ([ReleaseChangelog.dependencies()] as const) : ([] as const);
const variantFallback = flag
	? () => ({ kind: 1 as const, area: "docs" })
	: () => ({ kind: 2 as const, count: 1 });

const datedOptions = flag ? ({ plugins: [date] } as const) : ({ plugins: [] } as const);
const checkedOptions = flag
	? ({ definitions: dateRelease, plugins: [date] } as const)
	: ({ definitions: dateRelease, plugins: [] } as const);
const conflictingOptions = flag
	? ({ definitions: dateRelease, plugins: [date] } as const)
	: ({ definitions: dateRelease, plugins: [date, hash] } as const);

const annotatedOptions: Changelog.Options<Dated> = { definitions: dateRelease, plugins: [hash] };
const satisfyingOptions = {
	definitions: dateRelease,
	plugins: [hash],
} satisfies Changelog.Options<Dated>;

export const uncheckedOptions = Changelog.make(annotatedOptions);
export const selectedOptions: Changelog.Changelog<Dated> = Changelog.make(datedOptions);
export const spreadOptions = Changelog.make({ ...datedOptions });
export const selectedChecked = Changelog.make(checkedOptions);
export const forwardOptions = <M>(options?: Changelog.Options<M>) => Changelog.make(options);
export const forwardArguments = (...args: [] | [Changelog.Options<Dated>]) =>
	Changelog.make(...args);
export const forwardEitherOptions = (
	options: Changelog.Options<Dated> | Changelog.Options<Hashed>,
) => Changelog.make(options);
export const conditionalPlugins = Changelog.make({
	definitions: dependencyRelease,
	plugins: optionalPlugins,
});
export const conditionalFallback = Changelog.make({
	definitions: variantDefinitions,
	missingMetadata: variantFallback,
});

// @ts-expect-error one branch has a numeric `area`.
optionalLog.change(flag ? numeric : text);
// @ts-expect-error one branch has a numeric `area`.
optionalLog.change(flag ? [numeric] : [text]);
// @ts-expect-error `area` is a string in the first variant.
variantLog.change(Change.make("first", first)`First.`);
// @ts-expect-error `area` is a string in the first variant.
variantLog.change([Change.make("first", first)`First.`]);
Changelog.make({
	definitions: variantDefinitions,
	// @ts-expect-error `area` is a string in the first variant.
	missingMetadata: () => first,
});
Changelog.make({
	definitions: dependencyRelease,
	// @ts-expect-error one of the functions returns numbers.
	missingMetadata: flag ? () => numbers : () => undefined,
});
Changelog.make({
	definitions: dateRelease,
	// @ts-expect-error the definition declares no `hash`.
	plugins: [maybeHash],
});
Changelog.make({
	definitions: dateRelease,
	// @ts-expect-error one of the lists reads `hash`.
	plugins: [date] as Array<Document.Plugin<Dated>> | Array<Document.Plugin<Hashed>>,
});
// @ts-expect-error one of the options has a plugin that reads `hash`.
Changelog.make(conflictingOptions);
// @ts-expect-error the definition declares no `hash`.
Changelog.make(satisfyingOptions);
// @ts-expect-error `plugin` is not an option.
Changelog.make({ plugin: [date] });
Changelog.make({
	definitions: dateRelease,
	// @ts-expect-error the longer list reads `hash`.
	plugins: flag ? ([date] as const) : ([date, hash] as const),
});
