import { Predicate } from "effect";

import type { Package } from "deltafold";
import { DependencyKind } from "../../foundation/dependency.ts";
import type {
	RangeCheck,
	RangedRequirement,
	RangeHandler,
	ResolvedRequirement,
	StandardDependencyKind,
} from "../../foundation/dependency.ts";
import { issue, PlanError } from "../../foundation/error.ts";
import { ranges as npmRanges } from "../npm.ts";

export { DependencyKind };
export type {
	RangeCheck,
	RangedRequirement,
	RangeHandler,
	ResolvedRequirement,
	StandardDependencyKind,
};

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
	/**
	 * Dependency kind (`"prod"`, `"dev"`, `"peer"`, `"optional"`, `"build"`, or custom).
	 * Defaults to `"prod"`.
	 * @since @next
	 */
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
	| { readonly unsupported: true; readonly to?: never; readonly message?: string };

/**
 * Policy decision for one requirement. Consumers may omit `release` or `edit`; the
 * planner normalizes omitted fields to `null` in the plan. An omitted `range`, `manifest`,
 * or `private` comes from the requirement with the same dependent, kind, and dependency.
 *
 * @since 0.0.1
 */
export type Proposal = Requirement & {
	/** @since @next */
	readonly release?: ReleaseIntent | null;
	/** @since @next */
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
	/**
	 * The draft's `defaultRanges`. `auto` and `explicit` use it unless they set `ranges`.
	 * @since @next
	 */
	readonly defaultRanges?: RangeHandler;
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
	 * differs from the current range; `"never"` leaves ordinary manifest ranges untouched
	 * and produces neither edits nor range-driven releases for them.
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
	 * Range checker and rewriter for every dependent. Defaults to the context's
	 * `defaultRanges`, then to `Npm.ranges` from `@deltafold/release/npm`.
	 * @since @next
	 */
	readonly ranges?: RangeHandler;
};

const ignoreAsync = (result: unknown): boolean => {
	if (!Predicate.isPromiseLike(result)) return false;

	result.then(undefined, () => undefined);

	return true;
};

const checkRange = (
	ranges: RangeHandler,
	requirement: RangedRequirement,
	version: string,
): RangeCheck => {
	const result: unknown = ranges.check(requirement, version);

	if (
		ignoreAsync(result) ||
		(result !== "satisfied" && result !== "unsatisfied" && result !== "preserved")
	) {
		throw new PlanError(
			issue(
				"InvalidPolicyResult",
				'A range handler check must synchronously return "satisfied", "unsatisfied", or "preserved".',
			),
		);
	}

	return result;
};

const rewriteRange = (
	ranges: RangeHandler,
	requirement: RangedRequirement,
	version: string,
): string | undefined => {
	const result: unknown = ranges.rewrite(requirement, version);

	if (ignoreAsync(result) || (result !== undefined && typeof result !== "string")) {
		throw new PlanError(
			issue(
				"InvalidPolicyResult",
				"A range handler rewrite must synchronously return a string or undefined.",
			),
		);
	}

	return result;
};

const npmUnsupportedMessage =
	"only ^x.y.z, ~x.y.z, and exact canonical SemVer ranges can be rewritten with canonical SemVer targets";

const computeEdit = (
	requirement: RangedRequirement,
	version: string,
	status: RangeCheck,
	updateRanges: "out-of-range" | "always" | "never",
	ranges: RangeHandler,
): EditIntent | null => {
	if (status === "preserved" || updateRanges === "never") return null;

	if (status === "satisfied" && updateRanges === "out-of-range") return null;

	const rewritten = rewriteRange(ranges, requirement, version);

	if (rewritten === undefined) {
		return ranges === npmRanges
			? { unsupported: true, message: npmUnsupportedMessage }
			: { unsupported: true };
	}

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
	const ranges = options.ranges ?? context.defaultRanges ?? npmRanges;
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

			const status = checkRange(ranges, ranged, version);
			const edit = computeEdit(ranged, version, status, updateRanges, ranges);

			return { ...requirement, release: null, edit };
		}

		const status = checkRange(ranges, ranged, version);
		const edit = computeEdit(ranged, version, status, updateRanges, ranges);

		if (!canRelease) return { ...requirement, release: null, edit };

		if (edit !== null) {
			return { ...requirement, release: { mode, reason: "range-edit" }, edit };
		}

		if (status === "preserved" && preservedRanges === "release") {
			return { ...requirement, release: { mode, reason: "preserved-range" }, edit: null };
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
