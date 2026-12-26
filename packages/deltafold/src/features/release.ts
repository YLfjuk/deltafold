import type { Version } from "../foundation/version.ts";

/**
 * A version paired with metadata that stays outside the history graph.
 *
 * @since @next
 */
export type Release<M> = {
	readonly _tag: "Release";
	readonly version: Version;
	readonly metadata: M;
};

/**
 * Returns a release that pairs `version` with `metadata`.
 *
 * @example
 * ```ts
 * export const release200 = Release.make(v200, {
 * 	releasedAt: "2026-11-06T12:00:00Z",
 * 	commit: "abc123",
 * });
 * ```
 *
 * @since @next
 */
export const make = <const M>(version: Version, metadata: M): Release<M> => ({
	_tag: "Release",
	version,
	metadata,
});

/** @since @next */
export type Definition<M> = {
	readonly make: (version: Version, metadata: M) => Release<M>;
};

/**
 * What `define` returns: a `Definition` whose `make` also keeps the literal types of
 * each call's metadata. Annotate parameters with `Definition` instead.
 *
 * @since @next
 */
export type Factory<in M> = {
	// Without `in`, TypeScript lets a factory widen to one that accepts more metadata.
	readonly make: <const T extends M>(version: Version, metadata: T) => Release<T>;
};

/**
 * @example
 * ```ts
 * const DatedRelease = Release.define<{
 * 	readonly releasedAt: string;
 * 	readonly channel: "stable" | "beta";
 * }>();
 * export const release200 = DatedRelease.make(v200, {
 * 	releasedAt: "2026-11-06T12:00:00Z",
 * 	channel: "stable",
 * });
 * ```
 *
 * @since @next
 */
export const define = <M>(): Factory<M> => ({ make });
