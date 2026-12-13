import { Array as Arr, Order, Predicate, Result } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import { Version } from "deltafold";
import type { Change, Package } from "deltafold";
import { isDiagnostic } from "../../foundation/diagnostic.ts";
import { issue, PlanError } from "../../foundation/error.ts";
import { UnchangedOnInitial } from "../../foundation/initial.ts";
import { form, rewrite } from "../../foundation/npm/index.ts";
import * as VersionStrategy from "../../foundation/version-strategy.ts";
import type { Policy, Proposal, Requirement } from "./dependents-policy.ts";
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
	 * An independent strategy, possibly with another scheme. The package then leaves the
	 * shared calculation. A group is reused across releases, so a fixed version is passed
	 * to one plan instead.
	 */
	readonly version?: VersionStrategy.VersionStrategy<M, any, any, any>;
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

/** @since 0.0.1 */
export type Config<
	M extends object,
	V,
	I,
	D,
	Rs extends ReadonlyArray<Member<M>> = ReadonlyArray<Member<M>>,
> = {
	readonly packages: Rs;
	/** The change factory whose metadata type policies and strategies receive. */
	readonly change: Change.Definition<M>;
	/**
	 * The shared strategy for packages without their own. A fixed version would apply to
	 * every future release of the group, so literal targets are plan input only.
	 */
	readonly version: VersionStrategy.VersionStrategy<M, V, I, D>;
	readonly dependents?: Policy;
	readonly replacements?: ReadonlyArray<Replacement>;
	/** The export name of generated version modules. Defaults to `version`. */
	readonly exportName?: string;
};

type StrategyOf<R, Shared> = [R] extends [never]
	? Shared
	: R extends { readonly version: infer S extends VersionStrategy.Any }
		? S
		: Shared;
type RegistrationFor<Rs extends ReadonlyArray<unknown>, P> = Extract<
	Rs[number],
	P | { readonly package: P }
>;
type PackageOf<E> = E extends { readonly package: infer P } ? P : E;
type NameOf<P> = P extends Package.Package<any, infer N> ? N : string;
type OwnsStrategy<R, E> = [E] extends [{ readonly version: VersionStrategy.Any }]
	? true
	: [R] extends [never]
		? false
		: [R] extends [{ readonly version: VersionStrategy.Any }]
			? true
			: false;

/** @since 0.0.1 */
export type InputField<I> = undefined extends I ? { readonly input?: I } : { readonly input: I };

type RequiresInput<S> = [S] extends [never]
	? false
	: S extends VersionStrategy.Any
		? undefined extends VersionStrategy.InputOf<S>
			? false
			: true
		: false;

/** @since 0.0.1 */
export type SharedInputError<N extends string> =
	`${N} shares the group calculation; add version: <strategy> to calculate it with its own input`;

/** @since 0.0.1 */
export type Selection<M extends object, R, Shared, E> = SelectionFields<M, R, Shared, E> &
	(OwnsStrategy<R, E> extends true
		? InputField<VersionStrategy.InputOf<StrategyOf<R, Shared>>>
		: {
				/** Shared packages take the plan's `input`. */
				readonly input?: SharedInputError<NameOf<PackageOf<E>>>;
			});

type SelectionFields<M extends object, R, Shared, E> = {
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
				VersionStrategy.VersionOf<StrategyOf<R, Shared>>,
				VersionStrategy.InputOf<StrategyOf<R, Shared>>,
				VersionStrategy.DetailsOf<StrategyOf<R, Shared>>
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
> = E extends AnyPackage
	? // A bare package cannot carry the input its own strategy requires.
		RequiresInput<StrategyOf<RegistrationFor<Rs, E>, undefined>> extends true
		? Selection<M, RegistrationFor<Rs, E>, Shared, { readonly package: NoInfer<E> }>
		: E
	: Selection<M, RegistrationFor<Rs, PackageOf<E>>, Shared, E>;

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
> = {
	readonly [K in keyof Ps]: Checked<M, Rs, VersionStrategy.VersionStrategy<M, V, I, D>, Ps[K]>;
};

/**
 * `input` goes to the shared strategy (such as SemVer's `{ pre }`), validated by its
 * schema.
 *
 * @since 0.0.1
 */
export type Options<M extends object, V, I, D> = {
	/**
	 * An exact version for every shared package, decoded by the shared scheme, or a strategy
	 * replacing the shared one for this run.
	 */
	readonly version?: string | VersionStrategy.VersionStrategy<M, V, I, D>;
	readonly dependents?: Policy;
	readonly replacements?: ReadonlyArray<Replacement>;
} & InputField<I>;

/**
 * Options replace the configured value at the same level; arrays replace rather than
 * merge, and an empty array disables.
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
> = Options<M, V, I, D> & {
	readonly packages: Packages<M, V, I, D, Rs, Ps>;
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
	readonly source: "shared" | "override";
	readonly reason: "changes" | "target" | "dependencies" | "alignment";
	/** Range edits in this package's manifest. */
	readonly dependencies: ReadonlyArray<DependencyUpdate>;
	readonly previousFrom: PreviousFrom;
};

/** @since 0.0.1 */
export type PreviousFrom = "stated" | "history-head" | "initial";

/**
 * A range edit in a dependent's manifest. Generated version modules record these as
 * release metadata, which `ReleaseChangelog.dependencies()` renders.
 *
 * @since 0.0.1
 */
export type DependencyUpdate = {
	readonly dependent: string;
	readonly dependency: string;
	readonly field: string;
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
	/** Every policy decision, sorted by dependent, field, dependency, and action. */
	readonly dependents: ReadonlyArray<Proposal>;
	/** Every range edit, including private dependents that do not release. */
	readonly dependencyUpdates: ReadonlyArray<DependencyUpdate>;
	readonly replacements: ReadonlyArray<Replacement>;
	/** File locations for members that registered them, copied when the plan was made. */
	readonly files: ReadonlyMap<string, Files>;
	/** The export name of generated version modules. */
	readonly exportName: string;
	readonly explanations: ReadonlyArray<string>;
};

type RegisteredDetails<R> =
	R extends Registration<any> ? VersionStrategy.DetailsOf<NonNullable<R["version"]>> : never;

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
> = {
	readonly _tag: "ReleaseGroup";
	readonly id: string;
	readonly config: Config<M, V, I, D, Rs>;
	/** Reads and writes nothing. */
	readonly plan: <const Ps extends ReadonlyArray<Entry<Rs>>>(
		input: Input<M, V, I, D, Rs, Ps>,
	) => Result.Result<Plan<M, PlanDetails<D, Rs>>, PlanError>;
};

const fail = (...args: Parameters<typeof issue>): never => {
	throw new PlanError(issue(...args));
};

// The planner works on loosely typed values; the public types check them at the call site.
type LooseStrategy = VersionStrategy.Any & {
	readonly [UnchangedOnInitial]?: (input: unknown) => "align" | "drift";
};
type LooseSetting = string | LooseStrategy;
type LooseGroup = {
	readonly id: string;
	readonly config: Config<object, unknown, unknown, unknown>;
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

const byText = (select: (proposal: Proposal) => string) => Order.mapInput(Order.String, select);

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

	const planVersion = strategyOrLiteral(input.version, "The plan's version");
	const sharedStrategy: LooseStrategy =
		typeof planVersion === "function" ? planVersion : config.version;
	const sharedLiteral = typeof planVersion === "string" ? planVersion : undefined;
	const entries = selections.map((entry) => {
		const { selection } = entry;
		const name = selection.package.name;
		const chosen = strategyOrLiteral(selection.version, `${name}'s version`);
		const registered = strategyOrLiteral(entry.registered, `${name}'s registered version`);
		const ownStrategy =
			typeof chosen === "function"
				? chosen
				: typeof registered === "function"
					? registered
					: undefined;
		const literal = typeof chosen === "string" ? chosen : undefined;

		const strategy = ownStrategy ?? sharedStrategy;

		if (
			entry.previousFrom === "initial" &&
			literal === undefined &&
			(ownStrategy !== undefined || sharedLiteral === undefined)
		) {
			decodeWith(strategy, entry.initial, name);
		}

		return {
			...entry,
			strategy,
			literal,
			ownInput: selection.input,
			override: ownStrategy !== undefined || literal !== undefined,
		};
	});

	const policy = input.dependents ?? config.dependents;
	const requirements = input.requirements ?? [];
	// Packages that must release because of dependency updates, with the dependencies
	// responsible. Planning repeats until no new one appears.
	const required = new Map<string, Array<string>>();
	const dependenciesOf = (name: string): ReadonlyArray<string> => required.get(name) ?? [];

	const calculateVersions = () => {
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
			const omitted = source === "override" && group.every((entry) => entry.omitted);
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
			// An initial target is already the first version. Only established members can
			// supply a previous version to the strategy.
			const initial =
				literal === undefined &&
				!established.some(({ entry }) => entry.selection.changes.length > 0)
					? group.find((entry) => entry.initial !== undefined && wantsRelease(entry))
							?.initial
					: undefined;
			const initialDrift =
				initial !== undefined && strategy[UnchangedOnInitial]?.(validated) === "drift";
			const exact =
				literal ??
				(established.some(({ entry }) => wantsRelease(entry)) ? undefined : initial);
			const calculation: VersionStrategy.Calculation<unknown, unknown> =
				exact !== undefined
					? { version: decodeWith(strategy, exact, exact), unchanged: "align" }
					: run(strategy, {
							participants: established.map(({ entry, previous, ancestry }) => ({
								package: entry.selection.package.name,
								previous,
								ancestry,
								changes: entry.selection.changes,
								dependencies: dependenciesOf(entry.selection.package.name),
							})),
							input: validated,
						});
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
				const target = own === undefined ? calculation.version : own.version;
				const details =
					own === undefined ? calculation.details : (own.details ?? calculation.details);
				// A drifting dependent's patch belongs to that dependent alone.
				const placement =
					initialDrift && entry.initial !== undefined
						? initial
						: (exact ?? strategy.scheme.encode(target));
				const fromDependencies = dependenciesOf(name).length > 0;
				const intent = selection.changes.length > 0 || fromDependencies;

				if (!intent && initialDrift) {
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
					(calculation.unchanged === "drift" || placement === entry.previous?.id)
				) {
					keep(entry, calculation.unchanged === "drift" ? "drift" : "no-changes");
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
			entries.filter((entry) => !entry.override),
			sharedStrategy,
			sharedLiteral,
			input.input,
			"shared",
		);

		for (const entry of entries) {
			if (entry.override)
				place([entry], entry.strategy, entry.literal, entry.ownInput, "override");
		}

		if (entries.some((entry) => entry.override)) {
			explanations.push(
				"Packages with their own version setting do not take part in the shared calculation.",
			);
		}

		return { versions, unchanged, explanations };
	};

	let calculated = calculateVersions();
	let proposals: ReadonlyArray<Proposal> = [];

	for (let round = 0; ; round++) {
		const released = versionsOf(calculated.versions);
		const result: unknown =
			policy?.({
				requirements: requirements.filter((requirement) =>
					released.has(requirement.dependency),
				),
				members,
				versions: released,
			}) ?? [];

		if (ignoreAsync(result) || !Array.isArray(result)) {
			fail("InvalidPolicyResult", "A dependents policy must synchronously return proposals.");
		}

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the array shape is checked above
		proposals = result as ReadonlyArray<Proposal>;
		let added = false;

		for (const proposal of proposals) {
			if (proposal.action !== "release" || released.has(proposal.dependent)) continue;

			if (!members.includes(proposal.dependent)) {
				fail(
					"InvalidPolicyResult",
					`A policy cannot release ${proposal.dependent}, which is outside group "${id}".`,
					[proposal.dependent],
				);
			}

			const dependencies = required.get(proposal.dependent) ?? [];

			if (!dependencies.includes(proposal.dependency)) {
				dependencies.push(proposal.dependency);
				required.set(proposal.dependent, dependencies);
				added = true;
			}
		}

		if (!added) break;

		if (round > members.length) {
			fail(
				"InvalidPolicyResult",
				"Dependent releases did not settle; the dependents policy keeps proposing new work.",
			);
		}

		calculated = calculateVersions();
	}

	const released = versionsOf(calculated.versions);
	const sorted = Arr.sort(
		proposals,
		Order.combineAll([
			byText((proposal) => proposal.dependent),
			byText((proposal) => proposal.field),
			byText((proposal) => proposal.dependency),
			byText((proposal) => proposal.action),
		]),
	);
	const updates: Array<DependencyUpdate> = [];

	for (const proposal of sorted) {
		if (proposal.action !== "edit") continue;

		const range = form(proposal.range);
		const version = released.get(proposal.dependency);

		if (range._tag !== "Rewritable" || version === undefined) {
			return fail(
				"UnsupportedRange",
				`${proposal.manifest ?? proposal.dependent}: ${proposal.field}["${proposal.dependency}"] is "${proposal.range}". Only ^x.y.z, ~x.y.z, exact, and workspace: ranges can be updated.`,
				[
					...(proposal.manifest === undefined ? [] : [proposal.manifest]),
					proposal.dependent,
					proposal.dependency,
					proposal.field,
				],
			);
		}

		updates.push({
			dependent: proposal.dependent,
			dependency: proposal.dependency,
			field: proposal.field,
			manifest: proposal.manifest,
			from: proposal.range,
			to: rewrite(range, version),
			version,
		});
	}

	return {
		_tag: "ReleasePlan",
		group: owner,
		versions: calculated.versions.map((planned) => ({
			...planned,
			dependencies: updates.filter((update) => update.dependent === planned.package),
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
 * 	version: SemVerStrategy.make({ bump: (change) => change.metadata.bump }),
 * });
 * const plan = group.plan({ packages: [{ package: widgets, changes: [retries] }] });
 * ```
 *
 * @since 0.0.1
 */
export const make = <M extends object, V, I, D, const Rs extends ReadonlyArray<Member<M>>>(
	id: string,
	config: Config<M, V, I, D, Rs>,
): ReleaseGroup<M, V, I, D, Rs> => {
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

	if (!VersionStrategy.isVersionStrategy(config.version)) {
		throw new PlanError(
			issue(
				"NotAStrategy",
				"The group's version is not a version strategy. Build strategies with VersionStrategy.make.",
			),
		);
	}

	const names = config.packages.map((member) => registrationOf(member).package.name);
	const duplicates = names.filter((name, index) => names.indexOf(name) !== index);

	if (duplicates.length > 0)
		throw new PlanError(issue("DuplicatePackage", "Register each package once.", duplicates));

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the loose planner checks values the public types already constrain
	const loose = { id, config } as unknown as LooseGroup;
	const group = {
		_tag: "ReleaseGroup" as const,
		id,
		config,
		plan: (input: LooseInput) => planOrError(() => buildPlan(loose, input, owner)),
	};
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plan method's generic signature is enforced at the call site
	const owner = group as unknown as ReleaseGroup<M, V, I, D, Rs>;

	return owner;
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
>(
	id: string,
	config: Config<M, V, I, D, Rs>,
	input: Input<M, V, I, D, Rs, Ps>,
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
