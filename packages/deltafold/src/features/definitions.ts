import type * as Change from "../foundation/change.ts";
import type { Version } from "../foundation/version.ts";
import type * as Release from "./release.ts";

/**
 * The change and release factories a project shares across its packages. A project can
 * define either one alone. A plain object works wherever this type is accepted.
 *
 * @since @next
 */
export type Definitions<C extends object, R> = {
	readonly change?: Change.Definition<C>;
	readonly release?: Release.Definition<R>;
};

/**
 * Accepts definitions with any metadata. Its factories cannot be called, because their
 * metadata types are unknown.
 *
 * @since @next
 */
export type Any = {
	readonly change?: {
		readonly make: (
			id: string,
			metadata: never,
			relations?: Change.Relations,
		) => Change.Describe<object>;
	};
	readonly release?: {
		readonly make: (version: Version, metadata: never) => Release.Release<unknown>;
	};
};

// These distribute over unions. `keyof` a union has only the shared keys, and indexing one
// loses the factories of its other members.
type KeyOf<D> = D extends unknown ? keyof D : never;
type Slot<D, K extends PropertyKey> = D extends unknown
	? K extends keyof D
		? D[K]
		: never
	: never;

// `M & object` is `never` for primitive metadata, which no change result matches.
type ChangeOf<F> = F extends {
	readonly make: (id: string, metadata: infer M, ...rest: any) => unknown;
}
	? Change.Definition<M & object>
	: never;

type ReleaseOf<F> = F extends {
	readonly make: (version: Version, metadata: infer M) => unknown;
}
	? Release.Definition<M>
	: never;

type Checked<D extends Any> = {
	readonly change?: ChangeOf<Slot<D, "change">>;
	readonly release?: ReleaseOf<Slot<D, "release">>;
} & Readonly<Record<Exclude<KeyOf<D>, keyof Any>, never>>;

/**
 * Returns `definitions` unchanged, with its exact type. Unknown keys are type errors, and
 * so are factories whose result does not match the metadata they take.
 *
 * @example
 * ```ts
 * const definitions = Definitions.make({
 * 	change: Change.define<{ readonly breaking: boolean }>(),
 * 	release: Release.define<{ readonly releasedAt: string }>(),
 * });
 * ```
 *
 * @since @next
 */
export const make = <const D extends Any>(definitions: D & Checked<D>): D => definitions;
