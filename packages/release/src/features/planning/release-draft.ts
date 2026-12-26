import type { Types } from "effect";

import type { Change, Package, Version } from "deltafold";
import type * as VersionStrategy from "../../foundation/version-strategy.ts";
import type { Policy, Requirement } from "./dependents-policy.ts";
import type { Member, Mode, ReleaseGroup, Replacement } from "./release-group.ts";

type AnyPackage = Package.Package<any>;

type Setting<T, Key extends PropertyKey> = T extends unknown
	? Key extends keyof T
		? T[Key]
		: undefined
	: never;
type StrategyOf<S, Shared> = S extends VersionStrategy.Any ? S : Shared;
type PackageOf<E> = E extends { readonly package: infer P } ? P : E;
type NameOf<P> = P extends Package.Package<any, infer N> ? N : string;
// Mapping registrations or selections can give either side a union of package names.
type RegistrationFor<R, P> = R extends unknown
	? [NameOf<PackageOf<R>> & NameOf<P>] extends [never]
		? never
		: R
	: never;

/** @since 0.0.1 */
export type InputField<I> = undefined extends I ? { readonly input?: I } : { readonly input: I };

type RequiresInput<S> = S extends VersionStrategy.Any
	? undefined extends VersionStrategy.InputOf<S>
		? false
		: true
	: false;

/** @since 0.0.1 */
export type SharedInputError<N extends string> =
	`${N} shares the group calculation; add version: <strategy> to calculate it with its own input`;

/** @since 0.0.1 */
export type Selection<
	M extends object,
	R,
	Shared,
	E,
	Coordination extends Mode = "shared",
> = SelectionFields<M, StrategyOf<Setting<R, "versioning">, Shared>, E> &
	RequiredOverride<Setting<E, "version">> &
	// Check each possible strategy before combining its input with the others.
	Types.UnionToIntersection<
		MemberInput<Setting<R, "versioning">, Setting<E, "version">, Shared, E, Coordination>
	>;

// Otherwise a selection without the override could use the input rules of one with it.
type RequiredOverride<Override> = undefined extends Override
	? unknown
	: { readonly version: unknown };

type MemberInput<
	S,
	Override,
	Shared,
	E,
	Coordination extends Mode,
> = Override extends VersionStrategy.Any
	? InputField<VersionStrategy.InputOf<Override>>
	: Override extends string
		? { readonly input?: VersionStrategy.InputOf<StrategyOf<S, Shared>> }
		: RegisteredInput<S, Shared, E, Coordination>;

type RegisteredInput<S, Shared, E, Coordination extends Mode> = S extends VersionStrategy.Any
	? InputField<VersionStrategy.InputOf<S>>
	: S extends "independent" | ([Coordination] extends ["independent"] ? undefined : never)
		? { readonly input?: VersionStrategy.InputOf<Shared> }
		: {
				/** Shared packages take the plan's `input`. */
				readonly input?: SharedInputError<NameOf<PackageOf<E>>>;
			};

type OverrideOf<M extends object, Strategy> = VersionStrategy.VersionStrategy<
	M,
	VersionStrategy.VersionOf<Strategy>,
	VersionStrategy.InputOf<Strategy>,
	VersionStrategy.DetailsOf<Strategy>
>;

type SelectionBase<M extends object, P> = {
	readonly package: P;
	/**
	 * Select a recorded version by id. If omitted, the planner uses the plan's
	 * `previous` map or the sole head of the history.
	 */
	readonly previous?: Version.Version | string;
	/** Omitted means no changes. */
	readonly changes?: ReadonlyArray<Change.Change<M>>;
};

// Inference reads the whole entry, not its package.
type SelectionFields<M extends object, Strategy, E> = SelectionBase<M, PackageOf<NoInfer<E>>> & {
	/**
	 * An exact version for this run, decoded by the package's scheme, or a strategy that
	 * keeps the registered strategy's version and input types.
	 */
	readonly version?: string | OverrideOf<M, Strategy>;
};

/** @since 0.0.1 */
export type Entry<Rs extends ReadonlyArray<Member<any>>> =
	| PackageOf<Rs[number]>
	| { readonly package: PackageOf<Rs[number]> };

type Checked<
	M extends object,
	Rs extends ReadonlyArray<Member<M>>,
	Shared,
	E,
	Coordination extends Mode,
> = E extends unknown
	? // `EntryOf` accepts the packages of every group in a union, so check each group here.
		[PackageOf<E>] extends [PackageOf<Rs[number]>]
		? CheckedMember<M, Rs, Shared, E, Coordination>
		: Entry<Rs>
	: never;

type CheckedMember<
	M extends object,
	Rs extends ReadonlyArray<Member<M>>,
	Shared,
	E,
	Coordination extends Mode,
> = E extends AnyPackage
	? // A bare package cannot carry the input its own strategy requires.
		true extends RequiresInput<Setting<RegistrationFor<Rs[number], E>, "versioning">>
		? Selection<M, RegistrationFor<Rs[number], E>, Shared, { readonly package: NoInfer<E> }>
		: E
	: Selection<M, RegistrationFor<Rs[number], PackageOf<E>>, Shared, E, Coordination>;

/**
 * Omitting a member has the same effect as passing its bare package. It has no
 * changes or overrides and still takes part in the group calculation.
 *
 * @since 0.0.1
 */
export type Packages<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<Member<M>>,
	Ps extends ReadonlyArray<unknown>,
	Coordination extends Mode = "shared",
> = {
	readonly [K in keyof Ps]: Checked<
		M,
		Rs,
		VersionStrategy.VersionStrategy<M, V, I, D>,
		Ps[K],
		Coordination
	>;
};

/**
 * `input` goes to the shared strategy (such as SemVer's `{ pre }`), validated by its
 * schema.
 *
 * @since 0.0.1
 */
export type Options<M extends object, V, I, D> = {
	/**
	 * An exact target for every member that inherits the group settings, even in
	 * independent mode, or a replacement group strategy for this run.
	 */
	readonly version?: string | VersionStrategy.VersionStrategy<M, V, I, D>;
	readonly dependents?: Policy;
	readonly replacements?: ReadonlyArray<Replacement>;
} & InputField<I>;

type Settings<M extends object, V, I, D> = Options<M, V, I, D> & {
	/**
	 * Previous versions by package name. A selection's `previous` takes precedence.
	 * @since @next
	 */
	readonly previous?: ReadonlyMap<string, string>;
	readonly requirements?: ReadonlyArray<Requirement>;
};

// Splitting by override keeps each kind of selection with its own input rules.
type RegisteredSelection<M extends object, Shared, R, Coordination extends Mode> = R extends unknown
	? | (true extends RequiresInput<Setting<R, "versioning">> ? never : PackageOf<R>)
		| SelectionWith<M, Shared, R, undefined, Coordination>
		| SelectionWith<M, Shared, R, string, Coordination>
		| SelectionWith<
				M,
				Shared,
				R,
				OverrideOf<M, StrategyOf<Setting<R, "versioning">, Shared>>,
				Coordination
		  >
	: never;

type SelectionWith<
	M extends object,
	Shared,
	R,
	Override,
	Coordination extends Mode,
> = SelectionBase<M, PackageOf<R>> &
	(undefined extends Override ? { readonly version?: never } : { readonly version: Override }) &
	Types.UnionToIntersection<
		MemberInput<
			Setting<R, "versioning">,
			Override,
			Shared,
			{ package: PackageOf<R> },
			Coordination
		>
	>;

type SettingsOf<G> =
	G extends ReleaseGroup<infer M, infer V, infer I, infer D, any, any, any>
		? Settings<M, V, I, D>
		: never;

type PackagesOf<G, Ps extends ReadonlyArray<unknown>> =
	G extends ReleaseGroup<infer M, infer V, infer I, infer D, infer Rs, any, infer Coordination>
		? { readonly packages: Packages<M, V, I, D, Rs, Ps, Coordination> }
		: never;

/** @since @next */
export type EntryOf<G extends ReleaseGroup> = G extends unknown
	? Entry<G["config"]["packages"]>
	: never;

type SelectionCheck<G> =
	G extends ReleaseGroup<infer M, infer V, infer I, infer D, infer Rs, any, infer Coordination>
		? (
				selection: RegisteredSelection<
					M,
					VersionStrategy.VersionStrategy<M, V, I, D>,
					Rs[number],
					Coordination
				>,
			) => void
		: never;

/**
 * Any valid selection from `G`. When `G` is a union of groups, the selection is valid for
 * each of them.
 *
 * @since @next
 */
export type SelectionOf<G extends ReleaseGroup> =
	SelectionCheck<G> extends (selection: infer S) => void ? S : never;

/**
 * Options replace the configured value at the same level; arrays such as `replacements`
 * replace rather than merge, and an empty array disables them. `requirements` is an
 * explicit exception: edges merge across group config, plan input, and resolved manifests,
 * and an empty `requirements` list contributes no edges without erasing discovered ones.
 *
 * When `G` is a union of groups, the input must be valid for each of them.
 *
 * @since 0.0.1
 */
export type Input<
	G extends ReleaseGroup,
	Ps extends ReadonlyArray<unknown> = ReadonlyArray<SelectionOf<G>>,
> = Types.UnionToIntersection<SettingsOf<G>> & { readonly packages: Ps };

/**
 * Checks each selection in `Ps` against its registration in every group in `G`.
 *
 * @since @next
 */
export type Checks<
	G extends ReleaseGroup,
	Ps extends ReadonlyArray<unknown>,
> = Types.UnionToIntersection<PackagesOf<G, Ps>>;

/**
 * What to release from one group. Drafts are plain data, so change one by copying it, as in
 * `{ ...draft, version: "2.0.0" }`. `ReleasePlan.calculate` checks the copy's types again.
 *
 * @since @next
 */
export type ReleaseDraft<
	G extends ReleaseGroup = ReleaseGroup,
	Ps extends ReadonlyArray<unknown> = ReadonlyArray<SelectionOf<G>>,
> = Types.UnionToIntersection<SettingsOf<G>> & {
	readonly _tag: "ReleaseDraft";
	readonly group: G;
	readonly packages: Ps;
};

/**
 * Copies the own properties of `input` and checks types only. `ReleasePlan.calculate` reports
 * invalid selections and input.
 *
 * @example
 * ```ts
 * const draft = ReleaseDraft.make(group, {
 * 	packages: [{ package: widgets, changes: [retries] }],
 * });
 * const beta = { ...draft, input: { pre: { tag: "beta", continue: false } } };
 * ```
 *
 * @since @next
 */
export const make = <G extends ReleaseGroup, const Ps extends ReadonlyArray<EntryOf<G>>>(
	group: G,
	input: Input<G, Ps> & Checks<G, Ps>,
): ReleaseDraft<G, Ps> => ({
	...input,
	_tag: "ReleaseDraft",
	group,
});
