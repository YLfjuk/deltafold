import type { Effect, PlatformError, Types } from "effect";

import type { Change, Package } from "deltafold";
import type { DependencyMetadata } from "../../../foundation/dependency.ts";
import type { StepFailed } from "../../../foundation/error.ts";
import type { ReleasePlan } from "../release-plan.ts";
import { make } from "./operation.ts";
import type { Operation } from "./operation.ts";

type AnyPackage = Package.Package<any>;

// A step may add a `readonly` array, which TypeScript infers for literals, and later steps read
// that same array.
type Frozen<T> = T extends ReadonlyArray<unknown> ? Readonly<T> : T;

/**
 * Every field is optional: a definition's type cannot prove which fields the steps set. Without
 * a release definition, fields can have any name and read as `unknown`. Planning generates
 * `dependencies`, so its type does not come from the definition. Arrays are read-only, because
 * every reader gets the same one.
 *
 * @since @next
 */
export type Metadata<R> = DependencyMetadata &
	(unknown extends R
		? { readonly [field: string]: unknown }
		: R extends object
			? { readonly [K in keyof R as Exclude<K, "dependencies">]?: Frozen<R[K]> }
			: never);

/**
 * The files as earlier steps left them. Paths and patterns resolve as they do in the step
 * itself.
 *
 * @since @next
 */
export type StagedFiles = {
	/** Returns `null` for a missing file. */
	readonly read: (
		path: string,
	) => Effect.Effect<string | null, StepFailed | PlatformError.PlatformError>;
	/** Returns sorted paths, relative to the workspace root. */
	readonly glob: (
		files: string | ReadonlyArray<string>,
		options?: { readonly exclude?: ReadonlyArray<string> },
	) => Effect.Effect<ReadonlyArray<string>, StepFailed | PlatformError.PlatformError>;
};

// `object` stands for changes without definitions, whose fields can have any name.
type ChangeMetadata<M extends object> = object extends M ? Change.Metadata : M;

/** @since @next */
export type Release<M extends object = object, R = unknown> = {
	readonly package: AnyPackage;
	readonly version: string;
	readonly changes: ReadonlyArray<Change.Change<ChangeMetadata<M>>>;
	/** What earlier steps set, and the generated `dependencies`. */
	readonly metadata: Metadata<R>;
};

/** @since @next */
export type Context<M extends object = object, R = unknown> = {
	readonly plan: ReleasePlan;
	/** Every package this plan releases, in registration order. */
	readonly releases: ReadonlyArray<Release<M, R>>;
	readonly files: StagedFiles;
};

/**
 * A step inside `ReleaseStep.each` or `ReleaseStep.for` also gets the package it runs for.
 *
 * @since @next
 */
export type ScopedContext<M extends object = object, R = unknown> = Context<M, R> & Release<M, R>;

/**
 * Where a step can run: once for the workspace, or for one package.
 *
 * @since @next
 */
export type Scope = "workspace" | "package";

/**
 * `path` is relative to the workspace root.
 *
 * @since @next
 */
export type File = { readonly path: string; readonly content: string };

/** @since @next */
export type Selection = {
	/**
	 * Paths or glob patterns. `./` and `../` start at the package directory, or at the
	 * workspace root in an unscoped step. Other relative paths start at the workspace root.
	 */
	readonly files: string | ReadonlyArray<string>;
	/** `node_modules` and `.git` are always skipped. */
	readonly exclude?: ReadonlyArray<string>;
};

/**
 * What a step reads from its group. Any group will do when the step names no definitions.
 *
 * @since @next
 */
export type Reads<M extends object = object, R = unknown> = {
	readonly change: M;
	readonly release: R;
};

// Distributes, because `keyof` a union has only the names that every member shares.
type FieldsOf<A> = A extends unknown ? keyof A : never;

/**
 * One release step. It is plain data: only `ReleaseFiles.stage` runs its callbacks.
 *
 * `Needs` is what the group's definitions must supply, `Adds` is the metadata the step
 * contributes, and `Fields` is the names of its fields.
 *
 * A callback in a step that is declared on its own gets a `ScopedContext`. Annotate the
 * constant to use the step without a scope.
 *
 * @example
 * ```ts
 * const index: ReleaseStep.Step = File.create({
 * 	path: "RELEASES.md",
 * 	content: ({ releases }) => releases.map((release) => release.version).join("\n"),
 * });
 * ```
 *
 * @since @next
 */
export type Step<
	in S extends Scope = "workspace",
	in Needs = Reads,
	out Adds = never,
	out Fields extends PropertyKey = FieldsOf<Adds>,
> = {
	readonly _tag: "ReleaseStep";
	readonly operation: Operation;
	/** Exists only in types. */
	readonly "~types"?: {
		readonly scope: (scope: S) => void;
		readonly needs: (needs: Needs) => void;
		readonly adds: Adds;
		readonly fields: Fields;
	};
};

/** @since @next */
export type Any = Step<never, never, unknown, PropertyKey>;

/**
 * Metadata that a step can add in a group whose releases have the metadata `R`. Planning
 * generates `dependencies`, so no step can set it.
 *
 * @since @next
 */
export type Contribution<R> = (unknown extends R
	? object
	: R extends object
		? { readonly [K in keyof R as Exclude<K, "dependencies">]?: Frozen<R[K]> }
		: never) & { readonly dependencies?: never };

/**
 * The fields that a step can add in the same group. A type with one known field can also have
 * others, so the group checks the names too.
 *
 * @since @next
 */
export type ContributionFields<R> = unknown extends R ? PropertyKey : FieldsOf<R>;

type NeedsOf<S> = S extends Step<never, infer Needs, unknown, PropertyKey> ? Needs : never;
type AddsOf<S> = S extends Step<never, never, infer Adds, PropertyKey> ? Adds : never;
type AddedFields<S> = S extends Step<never, never, unknown, infer Fields> ? Fields : never;
type Scoped = Step<"package", never, unknown, PropertyKey>;

/**
 * Runs its steps in order for one releasing package, then for the next, in registration order.
 *
 * @example
 * ```ts
 * ReleaseStep.each(
 * 	Replace.since(),
 * 	Annotate.metadata({ channel: "stable" }),
 * );
 * ```
 *
 * @since @next
 */
export const each = <const Steps extends ReadonlyArray<Scoped>>(
	...steps: Steps
): Step<
	"workspace",
	Types.UnionToIntersection<NeedsOf<Steps[number]>>,
	AddsOf<Steps[number]>,
	AddedFields<Steps[number]>
> => make({ kind: "ReleaseStep.each", steps });

/**
 * Runs its steps in order when the plan releases `pkg`, and skips them otherwise. Naming a
 * package never releases it.
 *
 * @example
 * ```ts
 * // A private package bundled into widgets takes the version of widgets.
 * ReleaseStep.for(widgets, Replace.since({ files: ["./src/**\/*", "../internal/src/**\/*"] }));
 * ```
 *
 * @since @next
 */
const forPackage = <const Steps extends ReadonlyArray<Scoped>>(
	pkg: AnyPackage,
	...steps: Steps
): Step<
	"workspace",
	Types.UnionToIntersection<NeedsOf<Steps[number]>>,
	AddsOf<Steps[number]>,
	AddedFields<Steps[number]>
> => make({ kind: "ReleaseStep.for", package: pkg, steps });

export { forPackage as for };
