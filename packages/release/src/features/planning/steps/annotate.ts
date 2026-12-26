import type { Effect } from "effect";

import { step } from "./operation.ts";
import type { ContextOf, NoPackage, PackageOption, Returned, StepOptions } from "./operation.ts";
import type { Contribution, Reads, Scope, Step } from "./step.ts";

/** @since @next */
export type Options<M extends object = object, R = unknown> = StepOptions<M, R> & {
	/** Replaces values that earlier steps set. Without it, a different value fails. */
	readonly override?: boolean;
};

// Any object fits the metadata of a group without a release definition, including a function,
// a Promise, or an Effect that needs services.
type Plain<A> = A extends
	| ((...args: never) => unknown)
	| PromiseLike<unknown>
	| Effect.Effect<any, any, any>
	| ReadonlyArray<unknown>
	? never
	: A;

type Values = object | ((context: never) => unknown);

/**
 * Adds fields to the metadata of each package the step runs for. An unscoped step runs once and
 * adds the same fields to every released package. Fields merge one level deep.
 *
 * @example
 * ```ts
 * ReleaseStep.each(
 * 	Annotate.metadata(({ changes }) => ({ highlights: changes.map((change) => change.id) })),
 * );
 * ```
 *
 * @since @next
 */
export function metadata<
	const A extends Contribution<NoInfer<R>>,
	M extends object = object,
	R = unknown,
>(
	values: ((context: ContextOf<"package", M, R>) => Returned<A & Plain<A>>) | (A & Plain<A>),
	options: Options<M, R> & PackageOption,
): Step<"workspace", Reads<M, R>, A>;
export function metadata<
	const A extends Contribution<NoInfer<R>>,
	M extends object = object,
	R = unknown,
	S extends Scope = "package",
>(
	values: (context: ContextOf<S, M, R>) => Returned<A & Plain<A>>,
	options?: Options<M, R> & NoPackage,
): Step<S, Reads<M, R>, A>;
export function metadata<
	const A extends Contribution<NoInfer<R>>,
	M extends object = object,
	R = unknown,
>(values: A & Plain<A>, options?: Options<M, R> & NoPackage): Step<Scope, Reads<M, R>, A>;
export function metadata(values: Values, options: Options & Partial<PackageOption> = {}) {
	return step(
		{ kind: "Annotate.metadata", metadata: values, override: options.override ?? false },
		options.package,
	);
}
