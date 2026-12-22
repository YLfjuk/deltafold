import { Order, Predicate, Result } from "effect";
import type { Types } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import { Version } from "deltafold";
import type { Change, Package } from "deltafold";
import type { DependencyKind } from "../../foundation/dependency.ts";
import { isDiagnostic } from "../../foundation/diagnostic.ts";
import { issue, PlanError } from "../../foundation/error.ts";
import { ValidateInitial } from "../../foundation/initial.ts";
import * as VersionStrategy from "../../foundation/version-strategy.ts";
import { driftCheck, selectBaseline } from "./baseline.ts";
import type { Decision, Policy, Requirement } from "./dependents-policy.ts";
import {
	evaluatePolicy,
	failUnsupportedEdits,
	normalizeRequirements,
	serializeReasons,
} from "./dependents.ts";
import { registrationOf, selectMembers } from "./members.ts";
import type { SelectionInput } from "./members.ts";

type AnyPackage = Package.Package<any>;

/**
 * Relative paths resolve against the release config file's directory; absolute paths
 * must be inside the workspace. `ReleaseFiles.at` builds this from a package directory.
 *
 * @since 0.0.1
 */
export type Files = {
	/** The package manifest whose `version` field the release reads and updates. */
	readonly manifest: string;
	/** The directory that receives one generated module per version. */
	readonly versions: string;
	/**
	 * Whether apply keeps `index.ts` in the versions directory, a generated module that
	 * exports every version apply generated as `versions`. Defaults to `true`.
	 */
	readonly index?: boolean;
};

/** @since 0.0.1 */
export type Registration<M extends object> = {
	readonly package: AnyPackage;
	/**
	 * Exact first release target. Ignored once the package has a history.
	 * @since @next
	 */
	readonly initial?: string;
	/**
	 * `"independent"` runs the group strategy against this history alone.
	 * A strategy here also supplies its own scheme and input contract.
	 * @since @next
	 */
	readonly versioning?: "independent" | VersionStrategy.VersionStrategy<M, any, any, any>;
	readonly version?: never;
	/** Only workspace operations need file locations. */
	readonly files?: Files;
};

/** @since @next */
export type Member<M extends object> = AnyPackage | Registration<M>;

/**
 * Replaces a literal token with the version a package receives in this release.
 *
 * @since 0.0.1
 */
export type Replacement = {
	/** Glob patterns, relative to the release config file's directory. */
	readonly files: ReadonlyArray<string>;
	readonly exclude?: ReadonlyArray<string>;
	/** The literal token to replace, such as `@next`. */
	readonly match: string;
	readonly versionOf: AnyPackage;
};

/** @since @next */
export type Mode = "shared" | "independent";

/** @since @next */
export type Baseline<Limit extends string = never> =
	| "highest"
	| "require-matching"
	| {
			readonly select?: "highest";
			readonly maxDrift?: Limit | "none" | "any";
			readonly version?: never;
	  }
	| { readonly version: string; readonly select?: never; readonly maxDrift?: never };

/** @since @next */
export type Versioning<M extends object, V, I, D, Limit extends string = never> = {
	readonly strategy: VersionStrategy.VersionStrategy<M, V, I, D, Limit>;
} & (
	| {
			readonly mode?: "shared";
			/** Checks the starting versions before the group calculates a target. */
			readonly baseline?: Baseline<NoInfer<Limit>>;
			/** How far an unchanged member can lag behind the shared target. Defaults to `"none"`. */
			readonly drift?: NoInfer<Limit> | "none" | "any";
	  }
	| { readonly mode: "independent"; readonly baseline?: never; readonly drift?: never }
);

/** @since 0.0.1 */
export type Config<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<Member<M>> = ReadonlyArray<Member<M>>,
	Limit extends string = never,
	Coordination extends Mode = Mode,
> = {
	readonly packages: Rs;
	/** The change factory whose metadata type policies and strategies receive. */
	readonly change: Change.Definition<M>;
	/** @since @next */
	readonly versioning: Versioning<M, V, I, D, Limit> & { readonly mode?: Coordination };
	readonly dependents?: Policy;
	/**
	 * Static dependency edges combined with per-plan and manifest-resolved requirements.
	 * @since @next
	 */
	readonly requirements?: ReadonlyArray<Requirement>;
	readonly replacements?: ReadonlyArray<Replacement>;
	/** The export name of generated version modules. Defaults to `version`. */
	readonly exportName?: string;
};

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
	// Check each possible strategy before combining its input with the others.
	Types.UnionToIntersection<
		MemberInput<Setting<R, "versioning">, Setting<E, "version">, Shared, E, Coordination>
	>;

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

type SelectionFields<M extends object, Strategy, E> = {
	// Inference reads the whole entry, not its package.
	readonly package: PackageOf<NoInfer<E>>;
	/**
	 * Select a recorded version by id. If omitted, the planner uses the plan's
	 * `previous` map or the sole head of the history.
	 */
	readonly previous?: Version.Version | string;
	/** Omitted means no changes. */
	readonly changes?: ReadonlyArray<Change.Change<M>>;
	/**
	 * An exact version for this run, decoded by the package's scheme, or a strategy that
	 * keeps the registered strategy's version and input types.
	 */
	readonly version?:
		| string
		| VersionStrategy.VersionStrategy<
				M,
				VersionStrategy.VersionOf<Strategy>,
				VersionStrategy.InputOf<Strategy>,
				VersionStrategy.DetailsOf<Strategy>
		  >;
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

/**
 * Options replace the configured value at the same level; arrays such as `replacements`
 * replace rather than merge, and an empty array disables them. `requirements` is an
 * explicit exception: edges merge across group config, plan input, and resolved manifests,
 * and an empty `requirements` list contributes no edges without erasing discovered ones.
 *
 * @since 0.0.1
 */
export type Input<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<Member<M>>,
	Ps extends ReadonlyArray<unknown>,
	Coordination extends Mode = "shared",
> = Options<M, V, I, D> & {
	readonly packages: Packages<M, V, I, D, Rs, Ps, Coordination>;
	/**
	 * Previous versions by package name. A selection's `previous` takes precedence.
	 * @since @next
	 */
	readonly previous?: ReadonlyMap<string, string>;
	readonly requirements?: ReadonlyArray<Requirement>;
};

/** @since 0.0.1 */
export type PlannedVersion<D = unknown> = {
	readonly package: string;
	/** A first release has no predecessor. Other releases link to the package's own previous version. */
	readonly version: Version.Version;
	/** What the strategy reported about this version, such as SemVer's prerelease line. */
	readonly details: D | undefined;
	readonly source: "shared" | "independent" | "override";
	readonly reason: "changes" | "target" | "dependencies" | "alignment";
	/** Dependency updates recorded for this version, including edit-free dependency releases. */
	readonly dependencies: ReadonlyArray<PlannedDependency>;
	readonly previousFrom: PreviousFrom;
};

/** @since 0.0.1 */
export type PreviousFrom = "stated" | "history-head" | "initial";

/**
 * A dependency update recorded on a planned version. Generated version modules write
 * these as release metadata, which `ReleaseChangelog.dependencies()` renders.
 * `from` and `to` are omitted when the release did not edit a manifest range.
 *
 * @since @next
 */
export type PlannedDependency = {
	readonly dependent: string;
	readonly dependency: string;
	readonly kind: DependencyKind;
	readonly manifest?: string;
	readonly from?: string;
	readonly to?: string;
	/** The dependency's new version. */
	readonly version: string;
};

/**
 * A range edit in a dependent's manifest.
 *
 * @since 0.0.1
 */
export type DependencyUpdate = {
	readonly dependent: string;
	readonly dependency: string;
	/** @since @next */
	readonly kind: DependencyKind;
	readonly manifest?: string;
	readonly from: string;
	readonly to: string;
	/** The dependency's new version. */
	readonly version: string;
};

/** @since 0.0.1 */
export type Unchanged = {
	readonly package: string;
	readonly reason: "no-changes" | "drift";
} & (
	| { readonly previousFrom: "initial"; readonly version: undefined }
	| { readonly previousFrom: Exclude<PreviousFrom, "initial">; readonly version: string }
);

/** @since 0.0.1 */
export type Plan<M extends object = any, D = unknown> = {
	readonly _tag: "ReleasePlan";
	/** @since @next */
	readonly group: ReleaseGroup<M>;
	readonly versions: ReadonlyArray<PlannedVersion<D>>;
	readonly unchanged: ReadonlyArray<Unchanged>;
	/** Every policy decision, sorted by dependent, kind, and dependency. */
	readonly dependents: ReadonlyArray<Decision>;
	/** Every range edit, including private and opted-in external dependents that do not release. */
	readonly dependencyUpdates: ReadonlyArray<DependencyUpdate>;
	readonly replacements: ReadonlyArray<Replacement>;
	/** File locations for members that registered them, copied when the plan was made. */
	readonly files: ReadonlyMap<string, Files>;
	/** The export name of generated version modules. */
	readonly exportName: string;
	readonly explanations: ReadonlyArray<string>;
};

type RegisteredDetails<R> =
	R extends Registration<any> ? VersionStrategy.DetailsOf<NonNullable<R["versioning"]>> : never;

/** @since 0.0.1 */
export type PlanDetails<D, Rs extends ReadonlyArray<Member<any>>> =
	| D
	| RegisteredDetails<Rs[number]>;

/** @since @next */
export type ReleaseGroup<
	M extends object = any,
	V = any,
	I = any,
	D = any,
	Rs extends ReadonlyArray<Member<M>> = ReadonlyArray<Member<M>>,
	Limit extends string = any,
	Coordination extends Mode = Mode,
> = {
	readonly _tag: "ReleaseGroup";
	readonly id: string;
	readonly config: Config<M, V, I, D, Rs, Limit, Coordination>;
	/** Reads and writes nothing. */
	readonly plan: <const Ps extends ReadonlyArray<Entry<Rs>>>(
		input: Input<M, V, I, D, Rs, Ps, Coordination>,
	) => Result.Result<Plan<M, PlanDetails<D, Rs>>, PlanError>;
};

const fail = (...args: Parameters<typeof issue>): never => {
	throw new PlanError(issue(...args));
};

// The planner works on loosely typed values; the public types check them at the call site.
type LooseStrategy = VersionStrategy.Any & {
	readonly [ValidateInitial]?: (input: unknown) => void;
};
type LooseSetting = string | LooseStrategy;
type LooseGroup = {
	readonly id: string;
	readonly config: Config<
		object,
		unknown,
		unknown,
		unknown,
		ReadonlyArray<Member<object>>,
		string
	>;
};
type LooseInput = SelectionInput & {
	readonly version?: LooseSetting;
	readonly input?: unknown;
	readonly dependents?: Policy;
	readonly replacements?: ReadonlyArray<Replacement>;
	readonly requirements?: ReadonlyArray<Requirement>;
};

const strategyOrLiteral = (value: unknown, where: string): LooseSetting | undefined => {
	if (value === undefined || typeof value === "string") return value;

	if (VersionStrategy.isVersionStrategy(value)) return value;

	return fail(
		"NotAStrategy",
		`${where} is not a version strategy. Build strategies with VersionStrategy.make.`,
		[where],
	);
};

const decodeWith = (strategy: LooseStrategy, id: string, subject: string): unknown =>
	Result.getOrElse(strategy.scheme.decode(id), (message) =>
		fail("InvalidVersion", `${subject}: ${message}`, [subject, id]),
	);

const ancestryOf = (strategy: LooseStrategy, version: Version.Version, name: string) => {
	const ancestry: Array<unknown> = [];

	for (let current: Version.Version | undefined = version; current; current = current.previous) {
		ancestry.push(decodeWith(strategy, current.id, name));
	}

	return ancestry;
};

const describeIssue = (entry: StandardSchemaV1.Issue) => {
	const path = (entry.path ?? []).map((segment) =>
		String(typeof segment === "object" ? segment.key : segment),
	);
	return path.length === 0 ? entry.message : `${path.join(".")}: ${entry.message}`;
};

/**
 * Whether a callback returned a thenable (including a Promise from another realm). Planning
 * is synchronous and never awaits it, so a rejection is handled here instead of surfacing
 * as an unhandled rejection after the refusal.
 */
const ignoreAsync = (result: unknown): boolean => {
	if (!Predicate.isPromiseLike(result)) return false;

	result.then(undefined, () => undefined);

	return true;
};

const validateInput = (strategy: LooseStrategy, value: unknown, where: string): unknown => {
	const schema = strategy.input;

	if (schema === undefined) {
		if (value !== undefined) {
			fail("InvalidInput", `${strategy.name} takes no input, but ${where} is set.`, [
				strategy.name,
			]);
		}

		return undefined;
	}

	let result: unknown;

	try {
		result = schema["~standard"].validate(value);
	} catch (error) {
		return fail(
			"InvalidInput",
			`${strategy.name}'s input schema threw: ${error instanceof Error ? error.message : String(error)}`,
			[strategy.name],
		);
	}

	if (ignoreAsync(result)) {
		return fail(
			"InvalidInput",
			`${strategy.name}'s input schema validates asynchronously; planning needs synchronous validation.`,
			[strategy.name],
		);
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a synchronous Standard Schema result
	const outcome = result as StandardSchemaV1.Result<unknown>;

	if (outcome.issues !== undefined) {
		return fail(
			"InvalidInput",
			`${where} is not valid input for ${strategy.name}: ${outcome.issues.map(describeIssue).join("; ")}`,
			[strategy.name],
		);
	}

	return outcome.value;
};

const run = (
	strategy: LooseStrategy,
	context: VersionStrategy.Context<object, unknown, unknown>,
): VersionStrategy.Calculation<unknown, unknown> => {
	let result: unknown;

	try {
		result = strategy(context);
	} catch (error) {
		if (isDiagnostic(error)) throw error;

		if (error instanceof VersionStrategy.StrategyRefusal) {
			return fail("StrategyRefused", `${strategy.name}: ${error.message}`, [
				strategy.name,
				...error.subjects,
			]);
		}

		return fail(
			"InvalidStrategyResult",
			`${strategy.name} threw instead of refusing: ${error instanceof Error ? error.message : String(error)}`,
			[strategy.name],
		);
	}

	if (
		ignoreAsync(result) ||
		typeof result !== "object" ||
		result === null ||
		"then" in result ||
		!("version" in result) ||
		result.version === undefined
	) {
		return fail(
			"InvalidStrategyResult",
			`${strategy.name} must synchronously return { version }.`,
			[strategy.name],
		);
	}

	return result;
};

const versionsOf = (planned: ReadonlyArray<PlannedVersion>) =>
	new Map(planned.map((entry) => [entry.package, entry.version.id]));

const buildPlan = ({ id, config }: LooseGroup, input: LooseInput, owner: ReleaseGroup): Plan => {
	const registrations = config.packages.map(registrationOf);
	const members = registrations.map((registration) => registration.package.name);
	const selections = selectMembers(id, registrations, input, (name, version) => {
		const files = registrations.find((candidate) => candidate.package.name === name)?.files;
		const hint =
			files === undefined || files.index === false
				? ", so its ancestry is unknown."
				: `; spread the versions from ${files.versions}/index.ts into it.`;
		return fail("UnknownPrevious", `${name}@${version} is not in the package history${hint}`, [
			name,
			version,
		]);
	});

	const { versioning } = config;
	const planVersion = strategyOrLiteral(input.version, "The plan's version");
	const sharedStrategy: LooseStrategy =
		typeof planVersion === "function" ? planVersion : versioning.strategy;
	const sharedLiteral = typeof planVersion === "string" ? planVersion : undefined;
	const entries = selections.map((entry) => {
		const { selection } = entry;
		const name = selection.package.name;
		const chosen = strategyOrLiteral(selection.version, `${name}'s version`);
		const registered = entry.registered;
		const ownStrategy =
			typeof chosen === "function"
				? chosen
				: typeof registered === "function"
					? registered
					: undefined;
		const source: PlannedVersion["source"] =
			chosen !== undefined || ownStrategy !== undefined
				? "override"
				: registered === "independent" || versioning.mode === "independent"
					? "independent"
					: "shared";
		const literal =
			typeof chosen === "string"
				? chosen
				: chosen === undefined && registered === undefined
					? sharedLiteral
					: undefined;
		const strategy = ownStrategy ?? sharedStrategy;

		if (entry.previousFrom === "initial" && literal === undefined) {
			decodeWith(strategy, entry.initial, name);
		}

		return {
			...entry,
			strategy,
			literal,
			ownInput:
				ownStrategy !== undefined || selection.input !== undefined
					? selection.input
					: input.input,
			source,
		};
	});

	const policy = input.dependents ?? config.dependents;
	const requirements = normalizeRequirements([
		...(config.requirements ?? []),
		...(input.requirements ?? []),
	]);
	const previousByMember = new Map<string, string | undefined>(
		entries.map((entry) => [
			entry.selection.package.name,
			entry.previous === undefined ? undefined : entry.previous.id,
		]),
	);

	const calculateVersions = (
		reasonsByMember: ReadonlyMap<string, ReadonlyArray<VersionStrategy.DependencyReason>>,
	) => {
		const dependenciesOf = (name: string): ReadonlyArray<VersionStrategy.DependencyReason> =>
			reasonsByMember.get(name) ?? [];
		const explanations: Array<string> = [];
		const versions: Array<PlannedVersion> = [];
		const unchanged: Array<Unchanged> = [];
		const keep = (entry: (typeof entries)[number], reason: Unchanged["reason"]) => {
			const pkg = entry.selection.package.name;
			unchanged.push(
				entry.previousFrom === "initial"
					? { package: pkg, reason, previousFrom: "initial", version: undefined }
					: {
							package: pkg,
							reason,
							previousFrom: entry.previousFrom,
							version: entry.previous.id,
						},
			);
		};

		const place = (
			group: ReadonlyArray<(typeof entries)[number]>,
			strategy: LooseStrategy,
			literal: string | undefined,
			strategyInput: unknown,
			source: PlannedVersion["source"],
		) => {
			if (group.length === 0) return;

			const wantsRelease = (entry: (typeof entries)[number]) =>
				entry.selection.changes.length > 0 ||
				dependenciesOf(entry.selection.package.name).length > 0;
			const hasIntent = group.some(wantsRelease);
			const omitted = source !== "shared" && group.every((entry) => entry.omitted);
			const validated =
				literal === undefined && (hasIntent || !omitted)
					? validateInput(
							strategy,
							strategyInput,
							source === "shared"
								? "The plan's input"
								: `${group[0]?.selection.package.name}'s input`,
						)
					: undefined;

			if (!hasIntent && literal === undefined) {
				for (const entry of group) keep(entry, "no-changes");

				explanations.push(
					`No changes for ${group.map((entry) => entry.selection.package.name).join(", ")}; nothing to calculate.`,
				);

				return;
			}

			const decoded = group.map((entry) => {
				const ancestry =
					entry.previous === undefined
						? []
						: ancestryOf(strategy, entry.previous, entry.selection.package.name);
				return { entry, previous: ancestry[0], ancestry };
			});
			const established = decoded.filter(({ entry }) => entry.previous !== undefined);
			const participants = established.map(({ entry, previous, ancestry }) => ({
				package: entry.selection.package.name,
				previous,
				ancestry,
				changes: entry.selection.changes,
				dependencies: dependenciesOf(entry.selection.package.name),
			}));
			const shared = source === "shared" && literal === undefined;
			const selectionPolicy = shared ? versioning.baseline : undefined;
			const drift = shared ? versioning.drift : undefined;
			const drifting = drift !== undefined && drift !== "none";
			const scheme = strategy.scheme;
			const withinDrift = drifting ? driftCheck(scheme, drift) : undefined;
			const baseline = !shared
				? undefined
				: typeof selectionPolicy === "object" && selectionPolicy.version !== undefined
					? decodeWith(strategy, selectionPolicy.version, "The baseline")
					: selectBaseline(scheme, selectionPolicy, participants);
			// An initial target is already the first version. Only established members can
			// supply a previous version to the strategy.
			const initial =
				literal === undefined &&
				!established.some(({ entry }) => entry.selection.changes.length > 0)
					? group.find((entry) => entry.initial !== undefined && wantsRelease(entry))
							?.initial
					: undefined;

			if (initial !== undefined) strategy[ValidateInitial]?.(validated);

			const initialDrift = initial !== undefined && drifting;
			const exact =
				literal ??
				(initialDrift && established.some(({ entry }) => wantsRelease(entry))
					? undefined
					: initial);
			const calculation: VersionStrategy.Calculation<unknown, unknown> =
				exact !== undefined
					? { version: decodeWith(strategy, exact, exact), unchanged: "align" }
					: run(strategy, { participants, input: validated, baseline, drift: drifting });
			const sharedTarget = initialDrift
				? decodeWith(strategy, initial, initial)
				: calculation.version;
			const names = new Set(established.map(({ entry }) => entry.selection.package.name));
			const stray = (calculation.versions ?? []).filter((item) => !names.has(item.package));

			if (stray.length > 0) {
				fail(
					"InvalidStrategyResult",
					`${strategy.name} returned versions for packages outside its calculation.`,
					[strategy.name, ...stray.map((item) => item.package)],
				);
			}

			for (const { entry, previous } of decoded) {
				const { selection } = entry;
				const name = selection.package.name;
				const own = calculation.versions?.find((item) => item.package === name);
				const fromDependencies = dependenciesOf(name).length > 0;
				const intent = selection.changes.length > 0 || fromDependencies;
				const calculated = own === undefined ? calculation.version : own.version;
				// `drift` bounds every member without changes, including one with its own
				// dependency bump. A bump past the shared target is not a lag.
				const lags =
					fromDependencies &&
					selection.changes.length === 0 &&
					withinDrift !== undefined &&
					scheme.order(calculated, sharedTarget) < 0 &&
					!withinDrift(calculated, sharedTarget);
				const target =
					lags || (initialDrift && (!intent || entry.initial !== undefined))
						? sharedTarget
						: calculated;
				// An initial target can replace the calculated version. Details of the
				// replaced version must not follow the member to its new one.
				const describesTarget = (version: unknown) =>
					version === target || scheme.encode(version) === scheme.encode(target);
				const details =
					own !== undefined && describesTarget(own.version)
						? (own.details ?? calculation.details)
						: describesTarget(calculation.version)
							? calculation.details
							: undefined;
				// A drifting dependent's bump belongs to that dependent alone.
				const placement =
					initialDrift && entry.initial !== undefined
						? initial
						: (exact ?? strategy.scheme.encode(target));
				const canLag =
					!intent &&
					withinDrift !== undefined &&
					(entry.previous === undefined || withinDrift(previous, sharedTarget));

				if (initialDrift && canLag) {
					keep(entry, "drift");
					continue;
				}

				if (entry.previous !== undefined && strategy.scheme.order(target, previous) < 0) {
					fail(
						"Downgrade",
						`${placement} would downgrade ${name} from ${entry.previous.id}.`,
						[name],
					);
				}

				if (
					!intent &&
					(canLag ||
						(drift === undefined && calculation.unchanged === "drift") ||
						placement === entry.previous?.id)
				) {
					keep(
						entry,
						canLag || calculation.unchanged === "drift" ? "drift" : "no-changes",
					);
					continue;
				}

				if (
					entry.initial !== undefined &&
					literal === undefined &&
					entry.initial !== placement
				) {
					fail(
						"BaselineMismatch",
						`${name} starts at ${entry.initial}, but the shared target is ${placement}. Set version on the package for this plan to release it separately.`,
						[name, entry.initial, placement],
					);
				}

				if (selection.package.history.versions.some((known) => known.id === placement)) {
					fail(
						"ExistingVersion",
						`${name}@${placement} already exists in its history; new contents need a new version.`,
						[name, placement],
					);
				}

				const version = Version.make(placement, {
					previous: entry.previous,
					changes: [...selection.changes],
				});
				versions.push({
					package: name,
					version,
					details: entry.previous === undefined ? undefined : details,
					source,
					reason:
						literal !== undefined
							? "target"
							: selection.changes.length > 0
								? "changes"
								: fromDependencies
									? "dependencies"
									: "alignment",
					dependencies: [],
					previousFrom: entry.previousFrom,
				});
			}
		};

		place(
			entries.filter((entry) => entry.source === "shared"),
			sharedStrategy,
			sharedLiteral,
			input.input,
			"shared",
		);

		for (const entry of entries) {
			if (entry.source !== "shared")
				place([entry], entry.strategy, entry.literal, entry.ownInput, entry.source);
		}

		if (entries.some((entry) => entry.source !== "shared")) {
			const byRegistration = Order.mapInput(
				Order.Number,
				(member: { readonly package: string }) => members.indexOf(member.package),
			);
			versions.sort(byRegistration);
			unchanged.sort(byRegistration);
			explanations.push("Independent packages use their own histories.");
		}

		return { versions, unchanged, explanations };
	};

	const maxRounds = Math.max(16, (members.length + 1) * 4);
	let reasonsByMember: ReadonlyMap<
		string,
		ReadonlyArray<VersionStrategy.DependencyReason>
	> = new Map();
	let stateKey = serializeReasons(reasonsByMember);
	const seenStates = new Set<string>([stateKey]);

	let calculated = calculateVersions(reasonsByMember);
	let evaluated = evaluatePolicy({
		groupId: id,
		policy,
		requirements,
		members,
		released: versionsOf(calculated.versions),
		previous: previousByMember,
	});

	for (let round = 0; ; round++) {
		const nextKey = serializeReasons(evaluated.reasonsByMember);

		if (nextKey === stateKey) break;

		if (seenStates.has(nextKey) || round >= maxRounds) {
			fail(
				"NonConvergent",
				seenStates.has(nextKey)
					? "Dependent propagation oscillated and did not converge."
					: `Dependent propagation did not converge within ${maxRounds} passes.`,
				[...evaluated.reasonsByMember.keys()],
			);
		}

		seenStates.add(nextKey);
		reasonsByMember = evaluated.reasonsByMember;
		stateKey = nextKey;
		calculated = calculateVersions(reasonsByMember);
		evaluated = evaluatePolicy({
			groupId: id,
			policy,
			requirements,
			members,
			released: versionsOf(calculated.versions),
			previous: previousByMember,
		});
	}

	if (evaluated.unsupportedEdits.length > 0) failUnsupportedEdits(evaluated.unsupportedEdits);

	const sorted = evaluated.decisions;
	const updates: Array<DependencyUpdate> = sorted.flatMap((decision) =>
		decision.edit === null
			? []
			: {
					dependent: decision.dependent,
					dependency: decision.dependency,
					kind: decision.kind,
					...(decision.manifest === undefined ? {} : { manifest: decision.manifest }),
					from: decision.edit.from,
					to: decision.edit.to,
					version: decision.version,
				},
	);
	const recordedFor = (pkg: string): ReadonlyArray<PlannedDependency> =>
		sorted.flatMap((decision): ReadonlyArray<PlannedDependency> => {
			if (decision.dependent !== pkg) return [];

			if (decision.edit !== null) {
				return [
					{
						dependent: decision.dependent,
						dependency: decision.dependency,
						kind: decision.kind,
						...(decision.manifest === undefined ? {} : { manifest: decision.manifest }),
						from: decision.edit.from,
						to: decision.edit.to,
						version: decision.version,
					},
				];
			}

			if (decision.release?.status === "included") {
				return [
					{
						dependent: decision.dependent,
						dependency: decision.dependency,
						kind: decision.kind,
						...(decision.manifest === undefined ? {} : { manifest: decision.manifest }),
						version: decision.version,
					},
				];
			}

			return [];
		});

	return {
		_tag: "ReleasePlan",
		group: owner,
		versions: calculated.versions.map((planned) => ({
			...planned,
			dependencies: recordedFor(planned.package),
		})),
		unchanged: calculated.unchanged,
		dependents: sorted,
		dependencyUpdates: updates,
		// Copies, so changing the caller's configuration afterwards cannot change this plan.
		replacements: (input.replacements ?? config.replacements ?? []).map((rule) => ({
			files: [...rule.files],
			...(rule.exclude === undefined ? {} : { exclude: [...rule.exclude] }),
			match: rule.match,
			versionOf: rule.versionOf,
		})),
		files: new Map(
			registrations.flatMap(({ package: pkg, files }) =>
				files === undefined
					? []
					: [[pkg.name, { ...files, index: files.index ?? true }] as const],
			),
		),
		exportName: config.exportName ?? "version",
		explanations: [
			...entries.flatMap((entry) =>
				entry.previousFrom === "history-head"
					? `${entry.selection.package.name}: no previous stated; using the only head of its history, ${entry.previous.id}.`
					: [],
			),
			...calculated.explanations,
			// Releasing from a version that already has later versions forks beside them. It is
			// allowed: it may be intended, or come from a stale manifest or a bad merge.
			...calculated.versions.flatMap((planned) => {
				const from = planned.version.previous;
				const pkg = entries.find(
					(entry) => entry.selection.package.name === planned.package,
				)?.selection.package;
				const later =
					from === undefined || pkg === undefined
						? []
						: pkg.history.versions.filter(
								(version) => version.previous?.id === from.id,
							);
				return later.length === 0
					? []
					: `Note: ${planned.package}@${from?.id} already has later versions (${later.map((version) => version.id).join(", ")}); ${planned.version.id} forks beside them. Check the manifest or previous version if this is not intended.`;
			}),
		],
	};
};

const planOrError = (try_: () => Plan): Result.Result<Plan, PlanError> =>
	Result.try({
		try: try_,
		catch: (error) => {
			if (error instanceof PlanError) return error;

			if (error instanceof VersionStrategy.StrategyRefusal) {
				return new PlanError(issue("StrategyRefused", error.message, error.subjects));
			}

			return new PlanError(
				issue(
					"InvalidStrategyResult",
					`Planning failed: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		},
	});

/**
 * Declares a bounded release group with a stable identifier. Plans can only release its
 * registered packages. Strategies must be pure: the planner may call them several times.
 *
 * @example
 * ```ts
 * const group = ReleaseGroup.make("widgets", {
 * 	packages: [widgets],
 * 	change: ReleaseChange.define(),
 * 	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
 * });
 * const plan = group.plan({ packages: [{ package: widgets, changes: [retries] }] });
 * ```
 *
 * @since 0.0.1
 */
export const make = <
	M extends object,
	V,
	I,
	D,
	const Rs extends ReadonlyArray<Member<M>>,
	Limit extends string = never,
	Coordination extends Mode = "shared",
>(
	id: string,
	config: Config<M, V, I, D, Rs, Limit, Coordination>,
): ReleaseGroup<M, V, I, D, Rs, Limit, Coordination> => {
	if (id.trim() === "")
		throw new PlanError(issue("GroupId", "A release group needs a stable identifier."));

	if ("pre" in config || "input" in config) {
		throw new PlanError(
			issue(
				"InvalidPre",
				"Strategy input, such as pre, is a per-plan choice and cannot be configured on a group.",
			),
		);
	}

	if (!VersionStrategy.isVersionStrategy(config.versioning?.strategy)) {
		throw new PlanError(
			issue(
				"NotAStrategy",
				"The group's versioning.strategy is not a version strategy. Build strategies with VersionStrategy.make.",
			),
		);
	}

	const { mode, baseline, drift } = config.versioning;

	if (mode === "independent" && (baseline !== undefined || drift !== undefined))
		fail("InvalidInput", "Only shared groups can set baseline or drift.");

	if (
		typeof baseline === "object" &&
		"version" in baseline &&
		("select" in baseline || "maxDrift" in baseline)
	)
		fail(
			"InvalidInput",
			"An explicit baseline cannot also select or limit the starting versions.",
		);

	const names = config.packages.map((member) => {
		const registration = registrationOf(member);
		const setting = registration.versioning;

		if (
			"version" in registration ||
			(setting !== undefined &&
				setting !== "independent" &&
				!VersionStrategy.isVersionStrategy(setting))
		) {
			throw new PlanError(
				issue(
					"NotAStrategy",
					`${registration.package.name}'s setting is not a version strategy. Use versioning with "independent" or a strategy.`,
				),
			);
		}

		return registration.package.name;
	});
	const duplicates = names.filter((name, index) => names.indexOf(name) !== index);

	if (duplicates.length > 0)
		throw new PlanError(issue("DuplicatePackage", "Register each package once.", duplicates));

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the loose planner checks values the public types already constrain
	const loose = { id, config } as unknown as LooseGroup;
	const group = {
		_tag: "ReleaseGroup" as const,
		id,
		config,
		plan: (input: LooseInput) => planOrError(() => buildPlan(loose, input, group)),
	};
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plan method's generic signature is enforced at the call site
	return group as unknown as ReleaseGroup<M, V, I, D, Rs, Limit, Coordination>;
};

/**
 * Plans once without keeping the group. It takes the same stable group identifier.
 *
 * @since 0.0.1
 */
export const plan = <
	M extends object,
	V,
	I,
	D,
	const Rs extends ReadonlyArray<Member<M>>,
	const Ps extends ReadonlyArray<Entry<Rs>>,
	Limit extends string = never,
	Coordination extends Mode = "shared",
>(
	id: string,
	config: Config<M, V, I, D, Rs, Limit, Coordination>,
	input: Input<M, V, I, D, Rs, Ps, NoInfer<Coordination>>,
): Result.Result<Plan<M, PlanDetails<D, Rs>>, PlanError> =>
	Result.flatMap(
		Result.try({
			try: () => make(id, config),
			catch: (error) => {
				if (error instanceof PlanError) return error;

				throw error;
			},
		}),
		(group) => group.plan<Ps>(input),
	);
