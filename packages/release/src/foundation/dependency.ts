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
