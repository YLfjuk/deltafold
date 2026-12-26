import { Array as Arr, Predicate, Result, Schema, SemVer } from "effect";

import type { Change, Definitions, Package, Version as DeltafoldVersion } from "deltafold";
import { diagnose } from "../foundation/diagnostic.ts";
import { PlanError } from "../foundation/error.ts";
import { ValidateInitial } from "../foundation/initial.ts";
import * as VersionScheme from "../foundation/version-scheme.ts";
import * as VersionStrategy from "../foundation/version-strategy.ts";
import type { ValueOf } from "../types.ts";

/**
 * Prerelease stages are chosen per plan, never per change.
 *
 * @since 0.0.1
 */
export const Bump = {
	Major: "major",
	Minor: "minor",
	Patch: "patch",
} as const;

/** @since 0.0.1 */
export type Bump = ValueOf<typeof Bump>;

const isBump = Schema.is(Schema.Enum(Bump));

/**
 * Effect marks its `SemVer` module unstable, so this type may change with Effect releases.
 *
 * @since 0.0.1
 */
export type Version = SemVer.SemVer;

/**
 * The highest component that may differ. `"major"` and `"any"` both allow
 * unrestricted drift. Only a counter can change within a prerelease line.
 * @since @next
 */
export type Drift = "none" | "counter" | "prerelease" | Bump | "any";

type Level = Exclude<Drift, "none" | "any">;

const sameTarget = (a: Version, b: Version) =>
	a.major === b.major && a.minor === b.minor && a.patch === b.patch;

/**
 * Canonical SemVer ids. Build metadata is accepted by the scheme, so literal targets such
 * as `1.6.0+build.4` pass through; the strategy refuses to calculate from it.
 *
 * @since 0.0.1
 */
export const scheme = VersionScheme.make<Version, Level>({
	name: "semver",
	decode: (id) => {
		const parsed = SemVer.parse(id);

		if (Result.isFailure(parsed) || SemVer.format(parsed.success) !== id) {
			return Result.fail(`"${id}" is not a canonical SemVer version.`);
		}

		return Result.succeed(parsed.success);
	},
	encode: SemVer.format,
	order: SemVer.Order,
	withinDrift: {
		major: () => true,
		minor: (a, b) => a.major === b.major,
		patch: (a, b) => a.major === b.major && a.minor === b.minor,
		prerelease: sameTarget,
		counter: (a, b) => {
			if (SemVer.equals(a, b)) return true;

			const left = lineOf(a, []);
			const right = lineOf(b, []);

			return left !== undefined && right !== undefined && sameLine(left, right);
		},
	},
});

/**
 * Omit `pre` for a stable release.
 *
 * @since 0.0.1
 */
export type Pre = {
	readonly tag: string;
	/** `false` starts a new line; `true` continues the line `previous` is on. */
	readonly continue: boolean;
};

/** @since 0.0.1 */
export type Input = {
	readonly pre?: Pre;
	/**
	 * A stable target. With `pre`, the line prepares it (`3.0.0` with `beta` gives
	 * `3.0.0-beta.0`); without `pre`, it is the version itself.
	 */
	readonly target?: string;
};

/** @since 0.0.1 */
export const InputSchema = Schema.Struct({
	pre: Schema.optionalKey(Schema.Struct({ tag: Schema.String, continue: Schema.Boolean })),
	target: Schema.optionalKey(Schema.String),
});

/**
 * A prerelease line, derived from a version and its ancestry and never recorded:
 * `2.0.0-beta.3` is on the line with target `2.0.0`, tag `beta`, and counter 3. Packages
 * share a line when its target and tag match.
 *
 * @since 0.0.1
 */
export type Line = {
	/** The nearest stable ancestor, absent when the line starts at the root of the history. */
	readonly baseline: Version | undefined;
	/** The stable version the line is preparing. */
	readonly target: Version;
	readonly tag: string;
	readonly counter: number;
};

/** @since 0.0.1 */
export type Details = { readonly line: Line | undefined };

/** @since 0.0.1 */
export type EncodedLine = {
	readonly baseline: string | undefined;
	readonly target: string;
	readonly tag: string;
	readonly counter: number;
};

/**
 * Effect `SemVer` values do not serialize to JSON as ids; use this for JSON output.
 *
 * @since 0.0.1
 */
export const encodeLine = (line: Line): EncodedLine => ({
	baseline: line.baseline === undefined ? undefined : SemVer.format(line.baseline),
	target: SemVer.format(line.target),
	tag: line.tag,
	counter: line.counter,
});

/**
 * Parses `<target>-<tag>.<counter>` and takes `baseline` from the first stable version in
 * `ancestry`. Returns `undefined` for stable versions and prereleases in another shape.
 *
 * @since 0.0.1
 */
export const lineOf = (version: Version, ancestry: ReadonlyArray<Version>): Line | undefined => {
	const [tag, counter, ...rest] = version.prerelease;

	if (typeof tag !== "string" || typeof counter !== "number" || rest.length > 0) return undefined;

	return {
		baseline: ancestry.find((ancestor) => !SemVer.isPrerelease(ancestor)),
		target: SemVer.release(version),
		tag,
		counter,
	};
};

/** @since 0.0.1 */
export type Options<M extends object> = {
	/**
	 * Supplies the change metadata type of `bump`. Read for types only.
	 * @since @next
	 */
	readonly definitions?: Definitions.Definitions<M, any>;
	readonly bump: (change: Change.Change<M>) => Bump;
	/**
	 * Bump intent for each applicable dependency reason. Defaults to `"patch"`.
	 * @since @next
	 */
	readonly dependencyBump?: Bump | ((dependency: VersionStrategy.DependencyReason) => Bump);
	/** The strategy name shown in diagnostics. Defaults to `"semver"`. */
	readonly name?: string;
};

type Participant<M extends object> = VersionStrategy.Participant<M, Version>;

const dependencyOnly = (participant: Participant<object>) =>
	participant.changes.length === 0 && participant.dependencies.length > 0;

const magnitudeByBump = {
	[Bump.Patch]: 1,
	[Bump.Minor]: 2,
	[Bump.Major]: 3,
} as const satisfies Record<Bump, number>;

const strongest = (bumps: ReadonlyArray<Bump>): Bump | undefined =>
	bumps.reduce<Bump | undefined>(
		(best, bump) =>
			best === undefined || magnitudeByBump[bump] > magnitudeByBump[best] ? bump : best,
		undefined,
	);

const bumpStable = (version: Version, bump: Bump): Version =>
	bump === Bump.Major
		? SemVer.bumpMajor(version)
		: bump === Bump.Minor
			? SemVer.bumpMinor(version)
			: SemVer.bumpPatch(version);

const identifier = /^[0-9A-Za-z-]+$/;
const label = (participant: Participant<object>) =>
	`${participant.package}@${SemVer.format(participant.previous)}`;
const subjects = (participants: ReadonlyArray<Participant<object>>) =>
	participants.map((participant) => participant.package);
const failWith = diagnose;

const decode = (id: string): Version =>
	Result.getOrElse(scheme.decode(id), (message) => failWith("InvalidVersion", message, [id]));

const calculable = (version: Version, role: string): Version =>
	SemVer.hasBuild(version)
		? failWith(
				"InvalidVersion",
				`${role} ${SemVer.format(version)} has build metadata, which the SemVer strategy cannot calculate with.`,
				[SemVer.format(version)],
			)
		: version;

const ownLine = (participant: Participant<object>) =>
	lineOf(participant.previous, participant.ancestry);

// Packages share a line when its target and tag match; counters may differ.
const sameLine = (a: Line, b: Line) => SemVer.equals(a.target, b.target) && a.tag === b.tag;

/**
 * Participants on a stable version join the line; lines must share target and tag.
 * Carries the highest counter and highest known baseline.
 */
const sharedLine = (participants: ReadonlyArray<Participant<object>>, purpose: string): Line => {
	const unshaped = participants.filter(
		(participant) =>
			ownLine(participant) === undefined && SemVer.isPrerelease(participant.previous),
	);

	if (unshaped.length > 0) {
		failWith(
			"PrereleaseContext",
			`${purpose} needs prerelease versions shaped <target>-<tag>.<counter>; ${unshaped.map(label).join(", ")} is not.`,
			subjects(unshaped),
		);
	}

	const lines = participants.flatMap((participant) => ownLine(participant) ?? []);
	const [first] = lines;

	if (first === undefined || lines.some((line) => !sameLine(line, first))) {
		return failWith(
			"PrereleaseContext",
			`${purpose} needs one prerelease line; packages on a stable version join it, but lines with different targets or tags cannot share a calculation. Calculate independent lines separately.`,
			subjects(participants),
		);
	}

	const baselines = lines.flatMap((line) => line.baseline ?? []);

	return {
		...lines.reduce((best, line) => (line.counter > best.counter ? line : best), first),
		baseline: Arr.isReadonlyArrayNonEmpty(baselines)
			? calculable(
					Arr.reduce(baselines, baselines[0], (a, b) => SemVer.max(a, b)),
					"The line's baseline",
				)
			: undefined,
	};
};

const raise = (line: Line, bumps: ReadonlyArray<Bump>): Version => {
	const intent = strongest(bumps);

	if (intent === undefined || line.baseline === undefined) return line.target;

	return SemVer.max(line.target, bumpStable(line.baseline, intent));
};

const onLine = (target: Version, tag: string, counter: number): Version =>
	SemVer.withPrerelease(target, [tag, counter]);

/**
 * Stable plans bump the baseline by the strongest change or dependency bump. Prerelease
 * plans keep a line: `continue` keeps the line's target unless stronger intent raises it,
 * and the counter restarts at 0 whenever the tag or the target changes. A stable plan from
 * a prerelease promotes its line. In a drifting group, packages on one line keep their own
 * counters, and a dependency-only member on a stable plan gets its own `dependencyBump`
 * (default `"patch"`). Build metadata on a previous version is refused.
 *
 * @example
 * ```ts
 * const strategy = SemVerStrategy.make({
 * 	definitions: { change: ProjectChange },
 * 	bump: (change) => change.metadata.bump,
 * });
 * ```
 *
 * @since 0.0.1
 */
export const make = <M extends object>(
	options: Options<M>,
): VersionStrategy.VersionStrategy<M, Version, Input | undefined, Details, Level> => {
	const dependencyBumpFor = (dependency: VersionStrategy.DependencyReason): Bump => {
		const configured = options.dependencyBump;
		const bump: unknown =
			configured === undefined
				? Bump.Patch
				: typeof configured === "function"
					? configured(dependency)
					: configured;

		if (Predicate.isPromiseLike(bump)) {
			bump.then(undefined, () => undefined);

			return failWith(
				"InvalidBump",
				`Dependency "${dependency.dependency}" bump callback must be synchronous.`,
				[dependency.dependency],
			);
		}

		if (!isBump(bump)) {
			return failWith(
				"InvalidBump",
				`Dependency "${dependency.dependency}" has bump ${String(bump)}; use major, minor, or patch.`,
				[dependency.dependency],
			);
		}

		return bump;
	};

	const calculate = (
		participants: ReadonlyArray<Participant<M>>,
		input: Input,
		selected?: Version,
		bumpParticipants: ReadonlyArray<Participant<M>> = participants,
	): Version => {
		const built = participants.filter((participant) => SemVer.hasBuild(participant.previous));

		if (built.length > 0) {
			failWith(
				"InvalidVersion",
				`${built.map(label).join(", ")} has build metadata, which the SemVer strategy cannot calculate from.`,
				built.map(label),
			);
		}

		const versions = participants.map((participant) => participant.previous);

		if (!Arr.isReadonlyArrayNonEmpty(versions)) {
			return failWith("MissingMember", "A calculation needs at least one participant.");
		}

		const baseline = calculable(
			selected ?? Arr.reduce(versions, versions[0], (a, b) => SemVer.max(a, b)),
			"The baseline",
		);

		const bumps: Array<Bump> = bumpParticipants.flatMap((participant) => [
			...participant.changes.map((change) => {
				const bump: unknown = options.bump(change);

				if (!isBump(bump)) {
					return failWith(
						"InvalidBump",
						`Change "${change.id}" has bump ${String(bump)}; use major, minor, or patch.`,
						[change.id],
					);
				}

				return bump;
			}),
			...participant.dependencies.map(dependencyBumpFor),
		]);

		const target =
			input.target === undefined ? undefined : calculable(decode(input.target), "The target");
		const pre = input.pre;
		const hasPrerelease = versions.some(SemVer.isPrerelease);

		if (pre === undefined) {
			const line =
				hasPrerelease || SemVer.isPrerelease(baseline)
					? sharedLine(participants, "Promoting a prerelease to stable")
					: undefined;

			if (target !== undefined) return target;

			if (line !== undefined && SemVer.isPrerelease(baseline)) return raise(line, bumps);

			const intent = strongest(bumps);
			return intent === undefined ? baseline : bumpStable(baseline, intent);
		}

		if (
			!identifier.test(pre.tag) ||
			/^\d+$/.test(pre.tag) ||
			typeof pre.continue !== "boolean"
		) {
			failWith(
				"InvalidPre",
				"pre needs a non-numeric identifier tag and a boolean continue.",
				[pre.tag],
			);
		}

		if (target !== undefined && SemVer.isPrerelease(target)) {
			failWith(
				"PrereleaseTarget",
				`With pre, the target is the stable version the line prepares; use ${SemVer.format(SemVer.release(target))} instead of ${SemVer.format(target)}.`,
				[SemVer.format(target)],
			);
		}

		const prior = pre.continue
			? sharedLine(participants, "Continuing a prerelease line")
			: hasPrerelease
				? sharedLine(participants, "Starting a prerelease line")
				: undefined;

		if (!pre.continue && SemVer.isPrerelease(baseline) && prior === undefined) {
			failWith(
				"PrereleaseContext",
				`${SemVer.format(baseline)} is not shaped <target>-<tag>.<counter>, so its stable baseline is unknown.`,
				subjects(participants),
			);
		}

		const stableBase =
			prior !== undefined && (pre.continue || SemVer.isPrerelease(baseline))
				? prior.baseline
				: baseline;

		let next: Version;

		if (target !== undefined) next = target;
		else if (pre.continue && prior !== undefined) next = raise(prior, bumps);
		else {
			const intent = strongest(bumps);

			if (intent === undefined) {
				return failWith(
					"NoIntent",
					"Starting a prerelease line needs at least one change.",
				);
			}

			if (stableBase === undefined) {
				return failWith(
					"PrereleaseContext",
					`${SemVer.format(baseline)} has no stable ancestor to start a new line from; pass a target.`,
					subjects(participants),
				);
			}

			next = bumpStable(stableBase, intent);
		}

		const counter =
			pre.continue &&
			prior !== undefined &&
			SemVer.equals(prior.target, next) &&
			prior.tag === pre.tag
				? prior.counter + 1
				: 0;

		return onLine(next, pre.tag, counter);
	};

	const detailsFor = (participant: Participant<M>, version: Version): Details => ({
		line: lineOf(version, [version, ...participant.ancestry]),
	});

	const strategy = VersionStrategy.make<M, Version, Input | undefined, Details, Level>({
		name: options.name ?? "semver",
		scheme,
		input: Schema.toStandardSchemaV1(Schema.UndefinedOr(InputSchema)),
		calculate: ({ participants, input, baseline, drift }) => {
			const settings = input ?? {};
			const separateDependents =
				drift && settings.pre === undefined && settings.target === undefined;
			const authored = participants.filter((participant) => participant.changes.length > 0);
			const sharedBumpParticipants =
				separateDependents && authored.length > 0 ? authored : participants;

			// A dependency-only member can supply the shared line even when it gets its own bump.
			const shared = calculate(participants, settings, baseline, sharedBumpParticipants);
			const sharedLineOfResult = lineOf(shared, []);

			const versionFor = (participant: Participant<M>): Version => {
				if (separateDependents && dependencyOnly(participant))
					return calculate([participant], settings);

				// Drifting packages on a shared line keep their own counters.
				if (
					!drift ||
					settings.pre === undefined ||
					sharedLineOfResult === undefined ||
					(participant.changes.length === 0 && participant.dependencies.length === 0)
				) {
					return shared;
				}

				const line = ownLine(participant);
				const counter =
					settings.pre.continue &&
					line !== undefined &&
					sameLine(line, sharedLineOfResult)
						? line.counter + 1
						: 0;
				return onLine(sharedLineOfResult.target, sharedLineOfResult.tag, counter);
			};

			const [first] = participants;
			return {
				version: shared,
				...(first === undefined ? {} : { details: detailsFor(first, shared) }),
				versions: participants.map((participant) => {
					const version = versionFor(participant);
					return {
						package: participant.package,
						version,
						details: detailsFor(participant, version),
					};
				}),
			};
		},
	});

	return Object.assign(strategy, {
		[ValidateInitial]: (input: Input | undefined) => {
			if (input?.pre !== undefined || input?.target !== undefined) {
				diagnose(
					"InvalidInput",
					"A first release uses its initial target. Set version to the exact target for this plan instead of passing strategy input.",
					[strategy.name],
				);
			}
		},
	});
};

/** @since 0.0.1 */
export type LineChange = {
	readonly change: Change.Any;
	/** The prerelease versions that contain it, oldest first. */
	readonly versions: ReadonlyArray<string>;
	/** Changes on the line that revert it. */
	readonly revertedBy: ReadonlyArray<string>;
	/** Changes on the line that it reverts. */
	readonly reverts: ReadonlyArray<string>;
};

/** @since 0.0.1 */
export type PrereleaseChanges = {
	readonly package: string;
	readonly from: string;
	/** The last stable ancestor, absent when the line starts at the root of the history. */
	readonly stable: string | undefined;
	/** The prerelease versions of the line, oldest first. */
	readonly versions: ReadonlyArray<string>;
	/** Each change once, in order of first appearance. */
	readonly changes: ReadonlyArray<LineChange>;
};

/**
 * Lists the changes on the prerelease line that ends at `from`, back to its last stable
 * ancestor, following `previous`. It chooses nothing: a stable plan records exactly the
 * changes passed to it, so this listing is for deciding which ones to pass.
 *
 * @example
 * ```ts
 * const line = SemVerStrategy.prereleaseChanges(widgets, "2.0.0-rc.1");
 * ```
 *
 * @since 0.0.1
 */
export const prereleaseChanges = (
	pkg: Package.Package,
	from: DeltafoldVersion.Version | string,
): Result.Result<PrereleaseChanges, PlanError> =>
	Result.try({
		try: () => {
			const id = typeof from === "string" ? from : from.id;
			const start =
				pkg.history.versions.find((version) => version.id === id) ??
				failWith("UnknownPrevious", `${pkg.name}@${id} is not in the package history.`, [
					pkg.name,
					id,
				]);

			if (!SemVer.isPrerelease(decode(start.id))) {
				failWith("NotPrerelease", `${pkg.name}@${id} is not a prerelease.`, [pkg.name, id]);
			}

			const line: Array<DeltafoldVersion.Version> = [];
			let current: DeltafoldVersion.Version | undefined = start;

			while (current !== undefined && SemVer.isPrerelease(decode(current.id))) {
				line.unshift(current);
				current = current.previous;
			}

			const found = new Map<string, { change: Change.Any; versions: Array<string> }>();

			for (const version of line) {
				for (const change of version.changes) {
					const entry = found.get(change.id) ?? { change, versions: [] };
					entry.versions.push(version.id);
					found.set(change.id, entry);
				}
			}

			const presentOnLine = (ids: ReadonlyArray<string>) =>
				ids.filter((other) => found.has(other));

			return {
				package: pkg.name,
				from: id,
				stable: current?.id,
				versions: line.map((version) => version.id),
				changes: [...found.values()].map(({ change, versions }) => ({
					change,
					versions,
					reverts: presentOnLine(change.reverts.map((reverted) => reverted.id)),
					revertedBy: [...found.values()].flatMap((other) =>
						other.change.reverts.some((r) => r.id === change.id) ? other.change.id : [],
					),
				})),
			};
		},
		catch: (error) => {
			if (error instanceof PlanError) return error;

			throw error;
		},
	});
