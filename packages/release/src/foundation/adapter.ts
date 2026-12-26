import type { Result } from "effect";

import type { DependencyKind, RangeHandler } from "./dependency.ts";

/**
 * The facts read from one package manifest.
 *
 * @since @next
 */
export type Manifest = {
	/** Must equal the name of the package model. */
	readonly name?: string | undefined;
	/** Group members need one, unless the handler has no `setVersion`. */
	readonly version?: string | undefined;
	readonly private: boolean;
	readonly requirements: ReadonlyArray<{
		readonly dependency: string;
		readonly kind: DependencyKind;
		readonly range?: string | undefined;
	}>;
};

/**
 * `from` is the value `read` returned, so a handler can refuse to edit anything else.
 *
 * @since @next
 */
export type VersionEdit = { readonly from: string; readonly to: string };

/** @since @next */
export type RangeEdit = VersionEdit & {
	readonly dependency: string;
	readonly kind: DependencyKind;
};

/**
 * Reads and edits one manifest format as text. Every function must be pure and
 * synchronous. A failure message completes a sentence about the manifest, such as
 * `"it is not valid JSON"`.
 *
 * @since @next
 */
export type ManifestHandler = {
	/** Shown in issues, such as `"npm"`. */
	readonly name: string;
	/** The manifest's path, relative to the package directory. */
	readonly path: string;
	/** Dependency kinds the format can declare. Edges of other kinds are not checked against it. */
	readonly kinds: ReadonlyArray<DependencyKind>;
	readonly read: (text: string) => Result.Result<Manifest, string>;
	/**
	 * Returns the edited text. Leave it out when the format does not manage versions:
	 * a release then starts from a stated version or the package history.
	 */
	readonly setVersion?: (text: string, edit: VersionEdit) => Result.Result<string, string>;
	/** Returns the edited text. */
	readonly setRange: (text: string, edit: RangeEdit) => Result.Result<string, string>;
	/** What to do after manifests change, such as updating a lockfile. Reported, never run. */
	readonly followUp?: string;
};

/**
 * Manifest and range support for one package ecosystem, such as `Npm` from
 * `@deltafold/release/npm`.
 *
 * @since @next
 */
export type Adapter = {
	/** `path` replaces the ecosystem's usual manifest path. */
	readonly manifest: (options?: { readonly path?: string }) => ManifestHandler;
	readonly ranges: RangeHandler;
};
