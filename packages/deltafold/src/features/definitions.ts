import type * as Change from "../foundation/change.ts";
import type * as Release from "./release.ts";

/**
 * The change and release factories a project shares across its packages. A project can
 * define either one alone. A plain object works wherever this type is accepted.
 *
 * @since @next
 */
export type Definitions<C extends object = any, R = any> = {
	readonly change?: Change.Definition<C>;
	readonly release?: Release.Definition<R>;
};

/**
 * Returns `definitions` unchanged, with its exact type. Unknown keys are type errors.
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
export const make = <const D extends Definitions>(
	definitions: D & Readonly<Record<Exclude<keyof D, keyof Definitions>, never>>,
): D => definitions;
