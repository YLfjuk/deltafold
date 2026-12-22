import type { ValueOf } from "../types.ts";

/**
 * Standard dependency kinds across package ecosystems. Custom string kinds are also allowed.
 *
 * @since @next
 */
export const DependencyKind = {
	Prod: "prod",
	Dev: "dev",
	Peer: "peer",
	Optional: "optional",
	Build: "build",
} as const;

/** @since @next */
export type StandardDependencyKind = ValueOf<typeof DependencyKind>;

/** @since @next */
export type DependencyKind = StandardDependencyKind | (string & {});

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
