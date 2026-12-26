import type { KeyOfUnion, ValueOfUnion } from "../core/types/union.ts";
import type * as Change from "../foundation/change.ts";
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

// These drop the invalid members of a union, so a valid one cannot hide them.
type ValidChange<F> = F extends Change.Definition<infer _M> ? F : never;
type ValidRelease<F> = F extends Release.Definition<infer _M> ? F : never;

type Checked<D> = {
	readonly [K in KeyOfUnion<D> & ("change" | "release")]?: K extends "change"
		? ValidChange<ValueOfUnion<D, K>>
		: ValidRelease<ValueOfUnion<D, K>>;
} & Readonly<Record<Exclude<KeyOfUnion<D>, "change" | "release">, never>>;

// Valid definitions add nothing to the parameter type. A factory type there, or in the
// constraint of `D`, would replace the metadata types of a factory written inline.
type Validate<D> = [D] extends [Checked<D>] ? unknown : Checked<D>;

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
export const make = <const D extends object>(definitions: D & Validate<D>): D => definitions;
