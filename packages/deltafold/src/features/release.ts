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
 * Creates a release annotation for a changelog.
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
