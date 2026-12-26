import { Order, Predicate, Result } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import { Version } from "deltafold";
import type { DependencyKind, RangeHandler } from "../../foundation/dependency.ts";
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
import type { EntryOf, Input, ReleaseDraft } from "./release-draft.ts";
import type {
	Files,
	Member,
	Mode,
	Registration,
	ReleaseGroup,
	Replacement,
} from "./release-group.ts";
import type { Any } from "./steps/step.ts";
import { validateGroup } from "./validate-group.ts";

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

/** @since @next */
export type ReleasePlan<M extends object = any, D = unknown, R = any> = {
	readonly _tag: "ReleasePlan";
	readonly group: ReleaseGroup<M, any, any, any, ReadonlyArray<Member<M>>, any, Mode, R>;
	readonly versions: ReadonlyArray<PlannedVersion<D>>;
	readonly unchanged: ReadonlyArray<Unchanged>;
	/** Every policy decision, sorted by dependent, kind, and dependency. */
	readonly dependents: ReadonlyArray<Decision>;
	/** Every range edit, including private and opted-in external dependents that do not release. */
	readonly dependencyUpdates: ReadonlyArray<DependencyUpdate>;
	readonly replacements: ReadonlyArray<Replacement>;
	/** Copied from the group when the plan was made. */
	readonly steps: ReadonlyArray<Any>;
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
export type PlanOf<G extends ReleaseGroup> =
	G extends ReleaseGroup<infer M, any, any, infer D, infer Rs, any, any, infer R>
		? ReleasePlan<M, PlanDetails<D, Rs>, R>
		: never;

const fail = (...args: Parameters<typeof issue>): never => {
	throw new PlanError(issue(...args));
};

// The planner works on loosely typed values; the public types check them at the call site.
type LooseStrategy = VersionStrategy.Any & {
	readonly [ValidateInitial]?: (input: unknown) => void;
};
type LooseSetting = string | LooseStrategy;
type LooseDraft = SelectionInput & {
	readonly group: ReleaseGroup<
		object,
		unknown,
		unknown,
		unknown,
		ReadonlyArray<Member<object>>,
		string
	>;
	readonly version?: LooseSetting;
	readonly input?: unknown;
	readonly dependents?: Policy;
	readonly defaultRanges?: RangeHandler;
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

const buildPlan = (draft: LooseDraft): ReleasePlan => {
	const { id, config } = draft.group;
	validateGroup(id, config);

	const registrations = config.packages.map(registrationOf);
	const members = registrations.map((registration) => registration.package.name);
	const selections = selectMembers(id, registrations, draft, (name, version) => {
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
	const planVersion = strategyOrLiteral(draft.version, "The plan's version");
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
					: draft.input,
			source,
		};
	});

	const policy = draft.dependents ?? config.dependents;
	const requirements = normalizeRequirements([
		...(config.requirements ?? []),
		...(draft.requirements ?? []),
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
			draft.input,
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
		defaultRanges: draft.defaultRanges,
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
			defaultRanges: draft.defaultRanges,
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
		group: draft.group,
		versions: calculated.versions.map((planned) => ({
			...planned,
			dependencies: recordedFor(planned.package),
		})),
		unchanged: calculated.unchanged,
		dependents: sorted,
		dependencyUpdates: updates,
		// Copies, so changing the caller's configuration afterwards cannot change this plan.
		replacements: (draft.replacements ?? config.replacements ?? []).map((rule) => ({
			files: [...rule.files],
			...(rule.exclude === undefined ? {} : { exclude: [...rule.exclude] }),
			match: rule.match,
			versionOf: rule.versionOf,
		})),
		steps: [...(config.steps ?? [])],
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

/**
 * Reads and writes nothing.
 *
 * @example
 * ```ts
 * const plan = ReleasePlan.calculate(
 * 	ReleaseDraft.make(group, { packages: [{ package: widgets, changes: [retries] }] }),
 * );
 * ```
 *
 * @since @next
 */
export const calculate = <G extends ReleaseGroup, const Ps extends ReadonlyArray<EntryOf<G>>>(
	draft: ReleaseDraft<G, Ps> & Input<G, Ps>,
): Result.Result<PlanOf<G>, PlanError> =>
	Result.try({
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the planner checks loosely typed values that the public types already constrain
		try: () => buildPlan(draft as unknown as LooseDraft) as PlanOf<G>,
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
