import type { Effect } from "effect";

import type { Definitions, Package } from "deltafold";
import type { Any, Context, Scope, ScopedContext, Selection } from "./step.ts";

type AnyPackage = Package.Package<any>;

export type ContextOf<S extends Scope, M extends object, R> = [S] extends ["package"]
	? ScopedContext<M, R>
	: Context<M, R>;

type Selected = {
	readonly files: ReadonlyArray<string>;
	readonly exclude: ReadonlyArray<string>;
};

/** A callback returns its result or an Effect of it. */
export type Returned<A> = A | Effect.Effect<A, unknown>;

/** Accepts a callback for any context, so only the interpreter has to know which one it needs. */
type Callback = (context: never) => unknown;

/** The settings of a step, which the interpreter reads. */
export type Operation =
	| {
			readonly kind: "Annotate.metadata";
			readonly metadata: object | Callback;
			readonly override: boolean;
	  }
	| {
			readonly kind: "File.create";
			readonly path: string | Callback;
			readonly content: string | Callback;
	  }
	| {
			readonly kind: "File.transform";
			readonly selection: Selected;
			readonly transform: Callback;
	  }
	| {
			readonly kind: "File.rename";
			readonly selection: Selected;
			readonly to: string | Callback;
	  }
	| {
			readonly kind: "Replace.content";
			readonly selection: Selected;
			readonly match: string;
			readonly with: string | Callback;
	  }
	| { readonly kind: "Replace.since"; readonly selection: Selected }
	| { readonly kind: "ReleaseStep.each"; readonly steps: ReadonlyArray<Any> }
	| {
			readonly kind: "ReleaseStep.for";
			readonly package: AnyPackage;
			readonly steps: ReadonlyArray<Any>;
	  };

export type StepOptions<M extends object, R> = {
	/** Types the changes and metadata that callbacks read. Read for types only. */
	readonly definitions?: Definitions.Definitions<M, R>;
};

export type PackageOption = {
	/** Runs the step as if it were inside `ReleaseStep.for` with this package. */
	readonly package: AnyPackage;
};

/** Only steps that name no package can go inside a scope. */
export type NoPackage = { readonly package?: never };

/** Copied, so changing the caller's arrays afterwards cannot change the step. */
export const selectionOf = ({
	files,
	exclude = [],
}: {
	readonly files: Selection["files"];
	readonly exclude: Selection["exclude"] | undefined;
}) => ({ files: typeof files === "string" ? [files] : [...files], exclude: [...exclude] });

export const make = (operation: Operation) => ({ _tag: "ReleaseStep", operation }) as const;

export const step = (operation: Operation, pkg: AnyPackage | undefined) =>
	pkg === undefined
		? make(operation)
		: make({ kind: "ReleaseStep.for", package: pkg, steps: [make(operation)] });
