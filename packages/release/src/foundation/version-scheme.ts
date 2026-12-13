import type { Order, Result } from "effect";

/**
 * Has no bumping or prerelease rules; those belong to a `VersionStrategy`.
 *
 * @since 0.0.1
 */
export type VersionScheme<V, Limit extends string = never> = {
	/** Shown in diagnostics, such as `"semver"`. */
	readonly name: string;
	/** Failure messages become `InvalidVersion` issues. */
	readonly decode: (id: string) => Result.Result<V, string>;
	/** The canonical id written to history, file names, and manifests. */
	readonly encode: (version: V) => string;
	/** Selects the highest baseline and detects downgrades. */
	readonly order: Order.Order<V>;
	/**
	 * Compares two versions at a scheme-specific drift level.
	 * Every scheme supports `"none"` and `"any"` without this callback.
	 * @since @next
	 */
	readonly withinDrift?: (left: V, right: V, limit: Limit) => boolean;
};

/** @since 0.0.1 */
export const make = <V, Limit extends string = never>(
	scheme: VersionScheme<V, Limit>,
): VersionScheme<V, Limit> => scheme;
