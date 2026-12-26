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

type ChangeOf<F> = F extends Change.Definition<infer M> ? Change.Definition<M> : never;

type ReleaseOf<F> = F extends Release.Definition<infer M> ? Release.Definition<M> : never;

type Checked<D> = {
	readonly [K in KeyOfUnion<D>]?: K extends "change"
		? ChangeOf<ValueOfUnion<D, K>>
		: K extends "release"
			? ReleaseOf<ValueOfUnion<D, K>>
			: never;
};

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
export const make = <const D extends Definitions<any, any>>(definitions: D & Checked<D>): D =>
	definitions;
