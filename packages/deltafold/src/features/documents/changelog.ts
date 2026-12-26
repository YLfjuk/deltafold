import { Array as Arr, Order, Result, Schema, SemVer } from "effect";

import * as PackageConfig from "../../configs/package.ts";
import type * as Action from "../../foundation/action.ts";
import type * as Change from "../../foundation/change.ts";
import type { Prose } from "../../foundation/instruction.ts";
import type { Coverage, GuideItem, Plan, Step } from "../../foundation/plan.ts";
import type { Version } from "../../foundation/version.ts";
import type * as Definitions from "../definitions.ts";
import type { Package } from "../package.ts";
import { make as makeRelease } from "../release.ts";
import type { Release } from "../release.ts";
import * as Document from "./document.ts";
import { asRelease, blocksOf, insertAll } from "./sections.ts";

// Copies `Change.Metadata`, which declaration emit cannot name for a consumer that imports only
// this entry point.
type Untyped = { readonly [field: string]: unknown };

// Skips index signatures.
type KnownKeys<C> = C extends unknown
	? keyof { [K in keyof C as {} extends Record<K, true> ? never : K]: true }
	: never;

// Makes optional fields required, so that comparing two results finds the ones that only one
// side declares. A union member that is not an object, such as `undefined`, stays as it is.
type FieldsOf<C> = C extends object ? { readonly [K in KnownKeys<C> & keyof C]: C[K] } : C;

// Metadata without a declared field type, such as `Change.Metadata`, fits any object.
type Accepted<C extends object> = Untyped extends C
	? [KnownKeys<C>] extends [never]
		? object
		: C
	: C;

type IndexOf<M> = M extends object ? (string extends keyof M ? M[keyof M] : never) : never;

// The named fields of `M` that rule out the variant `F`, as a discriminant does.
type Excludes<M, F> = {
	[K in KnownKeys<M> & keyof M & keyof F]: [M[K] & F[K]] extends [never] ? K : never;
}[KnownKeys<M> & keyof M & keyof F];

// The fields of variant `F` that an index signature in `M` supplies with another type.
// TypeScript assigns such metadata to an optional field without comparing the two.
type Conflicts<M, F> = F extends object
	? [Excludes<M, F>] extends [never]
		? {
				[K in keyof F]: K extends KnownKeys<M>
					? never
					: K extends keyof M
						? unknown extends M[K]
							? never
							: M[K] extends F[K]
								? never
								: K
						: never;
			}[keyof F]
		: never
	: never;

type Misfits<M, F> = M extends unknown ? ([Conflicts<M, F>] extends [never] ? never : M) : never;

// No value has this property, so TypeScript rejects the argument and its error lists the
// declared fields.
type Rejected<C> = { readonly "~fields": FieldsOf<C> };

// The first comparison also accepts a generic caller whose `M` and `C` are the same type. The
// second one lets `M` leave optional fields out.
type Checked<M, C> = [FieldsOf<M>, IndexOf<M>] extends [FieldsOf<C>, IndexOf<C>]
	? unknown
	: [Misfits<M, FieldsOf<C>>] extends [never]
		? unknown
		: Rejected<C>;

type MetadataOf<D> =
	D extends ReadonlyArray<infer E>
		? MetadataOf<E>
		: D extends { readonly metadata: infer M }
			? M
			: never;

// Compares all members of a union at once, so that a valid draft cannot hide an invalid one.
// Skips changelogs without named fields, because the comparison rejects every generic draft.
type CheckedDrafts<D, C> = [KnownKeys<C>] extends [never] ? unknown : Checked<MetadataOf<D>, C>;

type OptionalKeys<X> = X extends unknown
	? { [K in KnownKeys<X> & keyof X]: {} extends Pick<X, K> ? K : never }[KnownKeys<X> & keyof X]
	: never;

// Skips a plugin without optional fields. TypeScript already checks its required ones, and the
// comparison rejects it while `M` is generic.
type CheckedPlugin<P, M> = [P] extends [Document.Plugin<infer X>]
	? [OptionalKeys<X>] extends [never]
		? unknown
		: [FieldsOf<M>] extends [FieldsOf<X>]
			? unknown
			: Rejected<X>
	: unknown;

// Intersects the checks, so that a valid plugin in `P` cannot hide an invalid one.
type AllChecked<P, M> = (P extends unknown ? (value: CheckedPlugin<P, M>) => void : never) extends (
	value: infer I,
) => void
	? I
	: never;

/**
 * First matching `select` wins; each change appears in at most one section.
 *
 * @since 0.0.1
 */
export type SectionDefinition<
	C extends object = Untyped,
	// Keep `F` a parameter. With `FieldsOf<C>` in the body, TypeScript misjudges the variance
	// of `C`, accepts sections it should reject, and rejects valid ones.
	F extends object = FieldsOf<C>,
> = {
	readonly _tag: "ChangelogSection";
	readonly id: string;
	readonly title: string;
	/**
	 * `~fields` is never set. Without it, TypeScript accepts a selector that reads optional
	 * fields the changelog does not declare.
	 */
	readonly select: (change: Change.Change<C> & { readonly "~fields"?: F }) => boolean;
};

/**
 * With `definitions`, `select` reads the metadata of the change definition. A changelog
 * accepts such a section only when its own `definitions` declare matching change metadata.
 *
 * @since 0.0.1
 */
export const section = <C extends object = Untyped>(
	id: string,
	options: {
		/** @since @next */
		readonly definitions?: {
			readonly change?: Change.Definition<C>;
			readonly release?: Definitions.Any["release"];
		};
		readonly title: string;
		readonly select: SectionDefinition<NoInfer<C>, NoInfer<FieldsOf<C>>>["select"];
	},
): SectionDefinition<C> => ({
	_tag: "ChangelogSection",
	id,
	title: options.title,
	select: options.select,
});

/** @since 0.0.1 */
export class ReleaseMetadataError extends Schema.TaggedError<
	ReleaseMetadataError,
	{ readonly brand: unique symbol }
>()("deltafold/ReleaseMetadataError", {
	reason: Schema.Literals(["duplicate", "unrelated", "missing"]),
	versions: Schema.Array(Schema.String),
	message: Schema.String,
}) {}

/** @since 0.0.1 */
export type HistoryOptions<M> = {
	/**
	 * Release metadata annotations, one per included version, in any order. Duplicate or
	 * unrelated annotations throw `ReleaseMetadataError`, and so do missing ones that
	 * `missingMetadata` does not supply.
	 */
	readonly releases: ReadonlyArray<Release<M>>;
	/** Selects versions of the package history by `id`. Defaults to every version. */
	readonly versions?: ReadonlyArray<Version>;
};

/** @since 0.0.1 */
export type GuideOptions = {
	/** The modeled package, for the guide title. */
	readonly package?: Package;
	/** Adds a section that lists omitted instructions and the rules responsible. */
	readonly explain?: boolean;
};

/** @since 0.0.1 */
export type Changelog<M, C extends object = Untyped, F extends object = FieldsOf<C>> = {
	readonly sections: ReadonlyArray<SectionDefinition<C, F>>;
	readonly plugins: ReadonlyArray<Document.Plugin<M>>;
	/**
	 * A document for changes that are not assigned to a release yet. A change already typed
	 * as `Change.Any` or `Change.Change` has lost its metadata type, so nothing checks its
	 * optional fields.
	 */
	readonly change: <
		D extends Change.Change<Accepted<C>> | ReadonlyArray<Change.Change<Accepted<C>>>,
	>(
		change: D & CheckedDrafts<D, C>,
		options?: { readonly title?: string },
	) => Document.Document;
	readonly release: (pkg: Package, release: Release<M>) => Document.Document;
	/**
	 * Release history, titled with the package name. Historical changes stay, including
	 * reverted ones. Releases are listed newest first by semver when every identifier
	 * parses, and in reverse registration order otherwise.
	 */
	readonly history: (pkg: Package, options: HistoryOptions<M>) => Document.Document;
	/**
	 * The resolved instructions of a plan. Cancelled instructions are omitted. Downgrade
	 * plans are titled as downgrades.
	 */
	readonly upgrade: (
		plan: Plan<Action.Any, Coverage>,
		options?: GuideOptions,
	) => Document.Document;
};

type MissingMetadata<M> = (
	context: Omit<Document.ReleaseContext<M>, "metadata">,
) => NoInfer<M> | undefined;

// The types that a property has in the union members of `O`, without `undefined`.
type PropertyOf<O, K extends string> = O extends { readonly [P in K]?: infer V }
	? unknown extends V
		? never
		: Exclude<V, undefined>
	: never;

// Leaves out optional `definitions`, so that existing calls with an `Options` value stay valid.
type DefinitionsOf<O> = O extends { readonly definitions: infer D } ? D : never;

type ElementOf<P> = P extends ReadonlyArray<infer E> ? E : never;

type SuppliedBy<S> = S extends (...args: never) => (infer T) | undefined ? T : never;

// Skips options without a release definition. `O` is `unknown` for calls with explicit type
// arguments, which have to keep accepting plugins with undeclared optional fields.
type CheckedOptions<O, M> = [PropertyOf<DefinitionsOf<O>, "release">] extends [never]
	? unknown
	: {
			readonly plugins?: ReadonlyArray<AllChecked<ElementOf<PropertyOf<O, "plugins">>, M>>;
			readonly missingMetadata?: Checked<SuppliedBy<PropertyOf<O, "missingMetadata">>, M>;
		};

// Resolves to `T`, but first lets TypeScript infer `A` as the types of all arguments. Inferring
// from the options instead keeps only one member of a union, because the parameter is optional.
// An intersection with the inferred type would accept misspelled options.
type Inferred<A extends ReadonlyArray<unknown>, T extends ReadonlyArray<unknown>> = [A] extends [
	never,
]
	? A
	: T;

/** @since 0.0.1 */
export type Options<M, C extends object = Untyped> = {
	/**
	 * Types the change metadata that sections read and `change` accepts, and the release
	 * metadata that plugins and annotations use. Declare every field that a plugin reads,
	 * including optional ones. `Changelog.make<M>(...)` and options typed as `Options<M>` do
	 * not check a plugin's optional fields or a dictionary that `missingMetadata` returns.
	 *
	 * Versions do not keep metadata types, so nothing checks the changes in a history. When
	 * older changes have other metadata, define a type that covers them too.
	 *
	 * @since @next
	 */
	readonly definitions?: Definitions.Definitions<C, M>;
	readonly sections?: ReadonlyArray<SectionDefinition<NoInfer<C>, NoInfer<FieldsOf<C>>>>;
	readonly plugins?: ReadonlyArray<Document.Plugin<M>>;
	/**
	 * The section for changes that no section selects, or `false` to leave them out. Its
	 * title defaults to "Changes" without `sections` and to "Other changes" with them.
	 */
	readonly other?: { readonly title: string } | false;
	/**
	 * Supplies metadata for each included version of a history that has no annotation.
	 * Return `undefined` to keep the "missing" error for that version.
	 *
	 * @since @next
	 */
	readonly missingMetadata?: MissingMetadata<M>;
};

const paragraphsOf = (text: string): ReadonlyArray<Document.Paragraph> =>
	text.split(/\n\s*\n/).flatMap((part) => {
		const normalized = part.replace(/\s*\n\s*/g, " ").trim();

		return normalized === "" ? [] : Document.Paragraph(normalized);
	});

/**
 * Versions do not keep the metadata types of their changes. The default type is sound,
 * because reading any field of an object yields a value or `undefined`. Nothing checks any
 * other `C`.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the consumer declares `C`
const selectable = <C extends object>(change: Change.Any) => change as Change.Change<C>;

const changeList = (changes: ReadonlyArray<Change.Any>) =>
	Document.List(changes.map((change) => paragraphsOf(change.description)));

const knows = (pkg: Package, version: Version) =>
	pkg.history.versions.some((known) => known.id === version.id);

const releaseOrder = (versions: ReadonlyArray<Version>): ReadonlyArray<Version> => {
	const parsed = versions.map((version) => SemVer.parse(version.id));

	if (!parsed.every(Result.isSuccess)) return Arr.reverse(versions);

	return Arr.sort(
		versions,
		Order.flip(
			Order.mapInput(SemVer.Order, (version: Version) => SemVer.parseUnsafe(version.id)),
		),
	);
};

const occurrenceBlocks = (action: Action.Any, prose: Prose | undefined) =>
	prose === undefined ? [Document.Paragraph(action.description)] : guideBlocks(prose);

const guideBlocks = (
	items: ReadonlyArray<GuideItem | Prose[number]>,
): ReadonlyArray<Document.Block> => {
	const blocks: Array<Document.Block> = [];
	let current: Array<Document.Inline> = [];
	const flush = () => {
		const trimmed = trimInlines(current);

		if (trimmed.length > 0) blocks.push(Document.Paragraph(trimmed));

		current = [];
	};

	for (const item of items) {
		switch (item._tag) {
			case "Text": {
				const [first = "", ...rest] = item.text.split(/\n\s*\n/);
				current.push(Document.Text(first.replace(/\s*\n\s*/g, " ")));

				for (const part of rest) {
					flush();
					current.push(Document.Text(part.replace(/\s*\n\s*/g, " ")));
				}

				break;
			}
			case "ActionRef": {
				current.push(Document.Text(item.action.description));
				break;
			}
			case "Occurrence": {
				const { action, instruction } = item.occurrence;

				if (instruction === undefined && trimInlines(current).length > 0) {
					current.push(Document.Text(action.description));
					break;
				}

				flush();
				blocks.push(...occurrenceBlocks(action, instruction?.content));
				break;
			}
			case "Group": {
				flush();
				blocks.push(Document.List(item.children.map((child) => guideBlocks(child))));
				break;
			}
		}
	}

	flush();

	return blocks;
};

const isBlankText = (value: Document.Inline) => value._tag === "Text" && value.value === "";

const trimInlines = (values: ReadonlyArray<Document.Inline>): ReadonlyArray<Document.Inline> => {
	const result = values.filter((value) => !isBlankText(value));
	const first = result[0];
	const last = result.at(-1);

	if (first?._tag === "Text") result[0] = Document.Text(first.value.trimStart());

	if (last?._tag === "Text") result[result.length - 1] = Document.Text(last.value.trimEnd());

	return result.filter((value) => !isBlankText(value));
};

// Generated sections take their identity from model identifiers under a kind that has no
// `/`, so any version or migration identifier renders without colliding with others.
const stepId = (step: Step) =>
	`${PackageConfig.name}/${step.direction === "forward" ? "step" : "revert"}/${step.migration.id}`;

/**
 * Without `sections`, a release lists all of its changes in one "Changes" section.
 *
 * @example
 * ```ts
 * const changelog = Changelog.make<ReleaseMetadata>({
 * 	sections: [
 * 		Changelog.section("breaking", {
 * 			title: "Breaking changes",
 * 			select: (change) => change.metadata.breaking === true,
 * 		}),
 * 		Changelog.section("fixes", {
 * 			title: "Fixes",
 * 			select: (change) => change.metadata.kind === "fixed",
 * 		}),
 * 	],
 * 	plugins: [contributorsPlugin],
 * });
 * Markdown.render(changelog.history(widgets, { releases: [release100, release200] }));
 * ```
 *
 * @example
 * ```ts
 * const definitions = {
 * 	change: Change.define<{ readonly breaking: boolean }>(),
 * 	release: Release.define<{ readonly releasedAt: string }>(),
 * };
 * const changelog = Changelog.make({
 * 	definitions,
 * 	sections: [
 * 		Changelog.section("breaking", {
 * 			definitions,
 * 			title: "Breaking changes",
 * 			select: (change) => change.metadata.breaking,
 * 		}),
 * 	],
 * });
 * ```
 *
 * @since 0.0.1
 */
export const make: <
	M = unknown,
	C extends object = Untyped,
	A extends ReadonlyArray<unknown> = ReadonlyArray<unknown>,
>(
	...args: Inferred<A, [options?: Options<M, C> & NoInfer<CheckedOptions<A[0], M>>]>
) => Changelog<M, C> = <M = unknown, C extends object = Untyped>(
	options: Options<M, C> = {},
): Changelog<M, C> => {
	const sections = options.sections ?? [];
	const plugins = options.plugins ?? [];
	const { missingMetadata } = options;
	const other = options.other ?? { title: sections.length === 0 ? "Changes" : "Other changes" };

	const changeSections = (
		changes: ReadonlyArray<Change.Any>,
	): ReadonlyArray<Document.Section> => {
		const grouped = new Map<string, Array<Change.Any>>();
		const unmatched: Array<Change.Any> = [];

		for (const change of changes) {
			const match = sections.find((definition) => definition.select(selectable<C>(change)));

			if (match === undefined) {
				unmatched.push(change);
				continue;
			}

			const list = grouped.get(match.id) ?? [];
			list.push(change);
			grouped.set(match.id, list);
		}

		const result = sections.flatMap((definition) => {
			const matched = grouped.get(definition.id);

			if (matched === undefined) return [];

			return Document.Section(definition.id, {
				title: definition.title,
				children: [changeList(matched)],
			});
		});

		if (other !== false && unmatched.length > 0) {
			result.push(
				Document.generatedSection(`${PackageConfig.name}/other`, {
					title: other.title,
					children: [changeList(unmatched)],
				}),
			);
		}

		return result;
	};

	const releaseSection = (context: Document.ReleaseContext<M>): Document.Section => {
		const base = asRelease(
			Document.generatedSection(`${PackageConfig.name}/release/${context.version.id}`, {
				title: context.version.id,
				children: changeSections(context.version.changes),
			}),
			context.version,
		);

		return insertAll(
			base,
			plugins.flatMap((plugin) =>
				plugin.scope === Document.Release
					? { at: plugin.at, blocks: blocksOf(plugin.resolve(context)) }
					: [],
			),
		);
	};

	const requireKnown = (pkg: Package, releases: ReadonlyArray<Release<M>>) => {
		const unrelated = releases.flatMap((release) =>
			knows(pkg, release.version) ? [] : release.version.id,
		);

		if (unrelated.length > 0) {
			throw new ReleaseMetadataError({
				reason: "unrelated",
				versions: unrelated,
				message: `Release metadata for ${unrelated.map((id) => `"${id}"`).join(", ")} does not belong to the history of "${pkg.name}".`,
			});
		}
	};

	return {
		sections,
		plugins,
		change: (input, changeOptions = {}) => {
			const changes = Arr.ensure(input);

			return {
				_tag: "Document",
				kind: "change",
				children: [
					Document.generatedSection(`${PackageConfig.name}/unreleased`, {
						title: changeOptions.title ?? "Unreleased",
						children: changeSections(changes),
					}),
				],
			};
		},
		release: (pkg, release) => {
			requireKnown(pkg, [release]);

			return {
				_tag: "Document",
				kind: "release",
				children: [
					releaseSection({
						package: pkg,
						version: release.version,
						metadata: release.metadata,
					}),
				],
			};
		},
		history: (pkg, historyOptions) => {
			const { releases } = historyOptions;
			requireKnown(pkg, releases);
			const byVersion = new Map<string, Release<M>>();
			const duplicates = new Set<string>();

			for (const release of releases) {
				if (byVersion.has(release.version.id)) duplicates.add(release.version.id);

				byVersion.set(release.version.id, release);
			}

			if (duplicates.size > 0) {
				throw new ReleaseMetadataError({
					reason: "duplicate",
					versions: [...duplicates],
					message: `Release metadata is supplied more than once for ${[...duplicates].map((id) => `"${id}"`).join(", ")}.`,
				});
			}

			const known = new Map(pkg.history.versions.map((version) => [version.id, version]));
			const included =
				historyOptions.versions?.map((version) => known.get(version.id) ?? version) ??
				pkg.history.versions;

			if (missingMetadata !== undefined) {
				for (const version of included) {
					if (byVersion.has(version.id) || !known.has(version.id)) continue;

					const metadata = missingMetadata({ package: pkg, version });

					if (metadata !== undefined) {
						byVersion.set(version.id, makeRelease<M>(version, metadata));
					}
				}
			}

			const missing = included.flatMap((version) =>
				byVersion.has(version.id) ? [] : version.id,
			);

			if (missing.length > 0) {
				throw new ReleaseMetadataError({
					reason: "missing",
					versions: missing,
					message: `Release metadata is missing for ${missing.map((id) => `"${id}"`).join(", ")}. Supply an annotation for each, or limit the document with the \`versions\` option.`,
				});
			}

			const contexts = releaseOrder(included).flatMap((version) => {
				const release = byVersion.get(version.id);

				return release === undefined
					? []
					: { package: pkg, version, metadata: release.metadata };
			});
			const root = insertAll(
				Document.generatedSection(`${PackageConfig.name}/package`, {
					title: pkg.name,
					children: contexts.map(releaseSection),
				}),
				plugins.flatMap((plugin) =>
					plugin.scope === Document.History
						? {
								at: plugin.at,
								blocks: blocksOf(
									plugin.resolve({ package: pkg, releases: contexts }),
								),
							}
						: [],
				),
			);

			return { _tag: "Document", kind: "history", children: [root] };
		},
		upgrade: (plan, guideOptions = {}) => {
			const verb =
				plan.direction === "downgrade"
					? "Downgrade"
					: plan.direction === "upgrade"
						? "Upgrade"
						: "Migrate";
			const subject =
				guideOptions.package === undefined ? "" : ` ${guideOptions.package.name}`;
			const shown = plan.steps.filter((step) => !step.omitted);
			const sharedEndpoints = (step: Step) =>
				shown.filter(
					(candidate) =>
						candidate.from.id === step.from.id && candidate.to.id === step.to.id,
				).length > 1;
			const stepSections = shown.map((step) =>
				Document.generatedSection(stepId(step), {
					title: `${step.from.id} to ${step.to.id}${sharedEndpoints(step) ? ` (${step.migration.id})` : ""}`,
					children: guideBlocks(step.guide),
				}),
			);
			const children: Array<Document.Block> =
				stepSections.length === 0
					? [Document.Paragraph("No migration work is needed.")]
					: stepSections;

			if (guideOptions.explain === true && plan.explanations.length > 0) {
				children.push(
					Document.generatedSection(`${PackageConfig.name}/explanations`, {
						title: "Omitted instructions",
						children: [
							Document.List(
								plan.explanations.map((explanation) => {
									if (explanation._tag === "OmittedStep") {
										return explanation.reason === "noop"
											? `Migration "${explanation.migration.id}" needs no work.`
											: `Rules removed every action of migration "${explanation.migration.id}".`;
									}

									const removed = explanation.removed.map(
										(occurrence) => occurrence.action.description,
									);
									const produced = explanation.produced.map(
										(occurrence) => occurrence.action.description,
									);

									return produced.length === 0
										? `Rule "${explanation.rule.id}" cancelled: ${removed.join("; ")}.`
										: `Rule "${explanation.rule.id}" replaced ${removed.join("; ")} with ${produced.join("; ")}.`;
								}),
							),
						],
					}),
				);
			}

			return {
				_tag: "Document",
				kind: plan.direction === "downgrade" ? "downgrade" : "upgrade",
				children: [
					Document.generatedSection(`${PackageConfig.name}/guide`, {
						title: `${verb}${subject} from ${plan.from.id} to ${plan.to.id}`,
						children,
					}),
				],
			};
		},
	};
};
