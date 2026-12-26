import type { Change, Definitions, Package } from "deltafold";
import type * as VersionStrategy from "../../foundation/version-strategy.ts";
import type { Policy, Requirement } from "./dependents-policy.ts";
import type { Any, Contribution, ContributionFields, Reads, Step } from "./steps/step.ts";
import { validateGroup } from "./validate-group.ts";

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
	R = unknown,
> = {
	readonly packages: Rs;
	/**
	 * The project's change and release factories. Strategies receive the change factory's
	 * metadata type. Read for types only.
	 * @since @next
	 */
	readonly definitions: Definitions.Definitions<M, R> & {
		readonly change: Change.Definition<M>;
	};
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

/** @since @next */
export type Steps<M extends object, R> = {
	/**
	 * What to edit and annotate in each release, in order. Planning does not run them:
	 * `ReleaseFiles.stage` does. `ReleaseFiles.prepare` refuses a plan that has steps.
	 */
	readonly steps?: ReadonlyArray<
		Step<
			"workspace",
			NoInfer<Reads<M, R>>,
			NoInfer<Contribution<R>>,
			NoInfer<ContributionFields<R>>
		>
	>;
};

/** Steps whose types only the group they came from has checked. */
type AnySteps = ReadonlyArray<Step<"workspace", never, unknown, PropertyKey>>;

/** @since @next */
export type ReleaseGroup<
	M extends object = any,
	V = any,
	I = any,
	D = any,
	Rs extends ReadonlyArray<Member<M>> = ReadonlyArray<Member<M>>,
	Limit extends string = any,
	Coordination extends Mode = Mode,
	R = any,
	Ss extends ReadonlyArray<Any> = ReadonlyArray<Any>,
> = {
	readonly _tag: "ReleaseGroup";
	readonly id: string;
	readonly config: Config<M, V, I, D, Rs, Limit, Coordination, R> & {
		/** Keeps the type of each step, so a group that copies this config checks them again. */
		readonly steps?: Ss;
	};
};

/**
 * Declares a bounded release group with a stable identifier. Plans can only release its
 * registered packages. Strategies must be pure: the planner may call them several times.
 *
 * @example
 * ```ts
 * const group = ReleaseGroup.make("widgets", {
 * 	packages: [widgets],
 * 	definitions: { change: ReleaseChange.define() },
 * 	versioning: { strategy: SemVerStrategy.make({ bump: (change) => change.metadata.bump }) },
 * });
 * const draft = ReleaseDraft.make(group, {
 * 	packages: [{ package: widgets, changes: [retries] }],
 * });
 * const plan = ReleasePlan.calculate(draft);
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
	R = unknown,
	const Ss extends AnySteps = readonly [],
>(
	id: string,
	config: Config<M, V, I, D, Rs, Limit, Coordination, R> & Steps<M, R> & { readonly steps?: Ss },
): ReleaseGroup<M, V, I, D, Rs, Limit, Coordination, R, Ss> => {
	validateGroup(id, config);

	return { _tag: "ReleaseGroup", id, config };
};
