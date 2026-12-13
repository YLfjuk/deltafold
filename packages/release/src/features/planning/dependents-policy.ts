import type { Package } from "deltafold";
import { DependencyKind } from "../../foundation/dependency.ts";
import type { StandardDependencyKind } from "../../foundation/dependency.ts";
import { ranges as npmRanges } from "../npm.ts";

export { DependencyKind };
export type { StandardDependencyKind };

/** @since @next */
export type PackageRef = string | Package.Package<any>;

/**
 * A dependency supplied directly or read from a workspace manifest.
 *
 * @since 0.0.1
 */
export type Requirement = {
	readonly dependency: PackageRef;
	readonly dependent: PackageRef;
	/** Dependency kind (`"prod"`, `"dev"`, `"peer"`, `"optional"`, `"build"`, or custom). Defaults to `"prod"`. */
	readonly kind?: DependencyKind;
	/** Declared range text, omitted for rangeless edges. */
	readonly range?: string;
	/** The dependent's manifest, relative to the workspace root. */
	readonly manifest?: string;
	/**
	 * Whether the dependent is private. Omitted is unspecified when merging with known
	 * facts for the same edge, and normalizes to `false` afterwards.
	 */
	readonly private?: boolean;
};

/**
 * A requirement normalized to package IDs, explicit kind, and boolean `private`.
 *
 * @since @next
 */
export type ResolvedRequirement = {
	readonly dependency: string;
	readonly dependent: string;
	readonly kind: DependencyKind;
	readonly range?: string;
	readonly manifest?: string;
	readonly private: boolean;
};

/** @since @next */
export type RangedRequirement = ResolvedRequirement & { readonly range: string };

/** @since @next */
export type RangeCheck = "satisfied" | "unsatisfied" | "preserved";

/**
 * Ecosystem- or scheme-specific range checking and rewriting for a dependents policy.
 *
 * @since @next
 */
export type RangeHandler = {
	readonly check: (requirement: RangedRequirement, version: string) => RangeCheck;
	/** Returns the rewritten range, or `undefined` when this handler cannot rewrite it. */
	readonly rewrite: (requirement: RangedRequirement, version: string) => string | undefined;
};

/**
 * Release intent separated from manifest edits.
 *
 * - `"auto"` adds an unselected member to the release and passes the reason to its strategy.
 * - `"explicit"` passes the reason when the member is already releasing, and reports a
 *   missing selection otherwise.
 *
 * @since @next
 */
export type ReleaseIntent = {
	readonly mode: "auto" | "explicit";
	readonly reason?: string;
};

/**
 * Concrete manifest edit intent separated from release intent.
 *
 * @since @next
 */
export type EditIntent =
	| { readonly to: string; readonly unsupported?: false }
	| { readonly unsupported: true; readonly message?: string };

/**
 * Policy decision for one requirement. Consumers may omit `release` or `edit`; the
 * planner normalizes omitted fields to `null` in the plan.
 *
 * @since 0.0.1
 */
export type Proposal = Requirement & {
	readonly release?: ReleaseIntent | null;
	readonly edit?: EditIntent | null;
};

/**
 * Normalized policy decision stored on `plan.dependents`.
 *
 * @since @next
 */
export type Decision = ResolvedRequirement & {
	/** `true` when `dependent` is outside this release group. */
	readonly external: boolean;
	/** The dependency's planned version. */
	readonly version: string;
	readonly release: {
		readonly mode: "auto" | "explicit";
		readonly status: "included" | "missing-selection";
		readonly reason: string | null;
	} | null;
	readonly edit: {
		readonly from: string;
		readonly to: string;
	} | null;
};

/** @since 0.0.1 */
export type Context = {
	/** Deduplicated requirements on packages this plan releases, sorted deterministically. */
	readonly requirements: ReadonlyArray<ResolvedRequirement>;
	readonly members: ReadonlyArray<string>;
	/** The version each released package receives. */
	readonly versions: ReadonlyMap<string, string>;
	/**
	 * Each group member's original previous version, or `undefined` on its first release.
	 * @since @next
	 */
	readonly previous: ReadonlyMap<string, string | undefined>;
};

/**
 * Must return synchronously. Planning repeats it until dependent reasons settle.
 *
 * @since 0.0.1
 */
export type Policy = (context: Context) => ReadonlyArray<Proposal>;

const defaultReleaseKinds: ReadonlyArray<DependencyKind> = [
	DependencyKind.Prod,
	DependencyKind.Peer,
	DependencyKind.Optional,
];

/**
 * Configures built-in `auto` and `explicit` dependents policies.
 *
 * @since 0.0.1
 */
export type Options = {
	/**
	 * When rewritable ranges are edited: `"out-of-range"` (default) edits only when the
	 * new version falls outside the range; `"always"` edits whenever the rewritten text
	 * differs from the current range; `"never"` leaves manifest ranges untouched.
	 */
	readonly updateRanges?: "out-of-range" | "always" | "never";
	/**
	 * Whether preserved ranges (such as `workspace:` and `catalog:`) request a dependent
	 * release without editing the manifest. Defaults to `"none"`.
	 * @since @next
	 */
	readonly preservedRanges?: "none" | "release";
	/**
	 * Whether rangeless edges request a dependent release without editing a manifest.
	 * Defaults to `"release"`.
	 * @since @next
	 */
	readonly rangeless?: "none" | "release";
	/**
	 * How dependents outside the release group are handled: `"report"` (default) reports
	 * them without edits or releases; `"edit"` rewrites their ranges without releasing them.
	 * @since @next
	 */
	readonly external?: "report" | "edit";
	/**
	 * Dependency kinds eligible to trigger a dependent release. Defaults to
	 * `["prod", "peer", "optional"]`.
	 * @since @next
	 */
	readonly releaseKinds?: ReadonlyArray<DependencyKind>;
	/**
	 * Range checker and rewriter. Defaults to `Npm.ranges` from `@deltafold/release/npm`.
	 * @since @next
	 */
	readonly ranges?: RangeHandler;
};

const computeEdit = (
	requirement: RangedRequirement,
	version: string,
	status: RangeCheck,
	updateRanges: "out-of-range" | "always" | "never",
	ranges: RangeHandler,
): EditIntent | null => {
	if (status === "preserved" || updateRanges === "never") return null;

	if (status === "satisfied" && updateRanges === "out-of-range") return null;

	const rewritten = ranges.rewrite(requirement, version);

	if (rewritten === undefined) return { unsupported: true };

	if (rewritten === requirement.range) return null;

	return { to: rewritten };
};

const decide = (
	context: Context,
	options: Options,
	mode: "auto" | "explicit",
): ReadonlyArray<Proposal> => {
	const updateRanges = options.updateRanges ?? "out-of-range";
	const preservedRanges = options.preservedRanges ?? "none";
	const rangeless = options.rangeless ?? "release";
	const externalMode = options.external ?? "report";
	const releaseKinds = options.releaseKinds ?? defaultReleaseKinds;
	const ranges = options.ranges ?? npmRanges;
	const memberSet = new Set(context.members);

	return context.requirements.map((requirement): Proposal => {
		const version = context.versions.get(requirement.dependency);

		if (version === undefined) return { ...requirement, release: null, edit: null };

		const isMember = memberSet.has(requirement.dependent);
		const canRelease =
			isMember && !requirement.private && releaseKinds.includes(requirement.kind);

		if (requirement.range === undefined) {
			return {
				...requirement,
				release:
					canRelease && rangeless === "release" ? { mode, reason: "dependency" } : null,
				edit: null,
			};
		}

		const ranged: RangedRequirement = { ...requirement, range: requirement.range };

		if (!isMember) {
			if (externalMode !== "edit") return { ...requirement, release: null, edit: null };

			const status = ranges.check(ranged, version);
			const edit = computeEdit(ranged, version, status, updateRanges, ranges);

			return { ...requirement, release: null, edit };
		}

		const status = ranges.check(ranged, version);
		const edit = computeEdit(ranged, version, status, updateRanges, ranges);

		if (!canRelease) return { ...requirement, release: null, edit };

		if (edit !== null) {
			return { ...requirement, release: { mode, reason: "range-edit" }, edit };
		}

		if (status === "preserved" && preservedRanges === "release") {
			return { ...requirement, release: { mode, reason: "preserved-range" }, edit: null };
		}

		if (status === "unsatisfied" && updateRanges === "never") {
			return { ...requirement, release: { mode, reason: "out-of-range" }, edit: null };
		}

		return { ...requirement, release: null, edit: null };
	});
};

/**
 * Automatically includes affected members in the release and edits their ranges.
 * External dependents are reported without being edited or released unless opted into edits.
 *
 * @since @next
 */
export const auto =
	(options: Options = {}): Policy =>
	(context) =>
		decide(context, options, "auto");

/**
 * Like `auto`, but an unselected member that needs a release is reported as a missing
 * selection rather than added automatically, and preparation refuses until it is selected.
 *
 * @since 0.0.1
 */
export const explicit =
	(options: Options = {}): Policy =>
	(context) =>
		decide(context, options, "explicit");
