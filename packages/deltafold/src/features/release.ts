import type { Version } from "../foundation/version.ts";

/**
 * Metadata for a version, kept outside the history graph. An annotation does
 * not imply that anyone published the version.
 *
 * @since @next
 */
export type Release<M> = {
	readonly _tag: "Release";
	readonly version: Version;
	readonly metadata: M;
};

/**
 * Keeps both arguments by reference.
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
