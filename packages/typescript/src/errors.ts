import { Predicate, Schema } from "effect";

import type { Handler } from "deltafold";
import type { Info } from "./project.ts";

/**
 * The handler refused the edits for a file: an edit outside the text, overlapping
 * edits, an edit to a file the transform may not change, a name position that
 * `edit.rename` does not support, or edited JSON that no longer parses.
 *
 * @since @next
 */
export class EditRejected extends Schema.TaggedError<
	EditRejected,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/EditRejected", {
	path: Schema.String,
	reason: Schema.String,
	/** Empty when an offset is not finite. The reason then names the offsets. */
	ranges: Schema.Array(Schema.Struct({ pos: Schema.Finite, end: Schema.Finite })),
}) {
	override get message() {
		return `Edits for ${this.path} were rejected: ${this.reason}`;
	}
}

/**
 * The file's transform did not run. A project transform does not run while any of its
 * matched files has syntax errors.
 *
 * @since @next
 */
export class SyntaxErrors extends Schema.TaggedError<
	SyntaxErrors,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/SyntaxErrors", {
	path: Schema.String,
	messages: Schema.Array(Schema.String),
}) {
	override get message() {
		return `${this.path} has syntax errors`;
	}
}

/**
 * `path` is missing for a project transform's own error and for an edit to a file
 * outside its project.
 *
 * @since @next
 */
export type Failure<C> = {
	readonly project: Info;
	readonly path?: string;
	readonly cause: C;
};

/**
 * `Handler.UnexpectedHandlerError` wraps an error that no guard recognized, or an
 * Effect transform's defect.
 *
 * @since @next
 */
export type AdapterCause = Handler.UnexpectedHandlerError | EditRejected | SyntaxErrors;

/**
 * No file was written. Every transform runs before the action fails, so `failures`
 * lists all of them, sorted by path and project.
 *
 * @since @next
 */
export class TransformFailed<out E = never> extends Schema.TaggedError<
	TransformFailed,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/TransformFailed", {
	actionId: Schema.String,
	root: Schema.String,
	failures: Schema.Array(
		Schema.declare(
			(value): value is Failure<unknown> =>
				Predicate.hasProperty(value, "project") && Predicate.hasProperty(value, "cause"),
		),
	),
}) {
	declare readonly failures: ReadonlyArray<Failure<E | AdapterCause>>;

	// oxlint-disable-next-line eslint/no-useless-constructor -- binds the input to the type parameters
	constructor(
		props: {
			readonly actionId: string;
			readonly root: string;
			readonly failures: ReadonlyArray<Failure<E | AdapterCause>>;
		},
		options?: Schema.MakeOptions,
	) {
		super(props, options);
	}

	override get message() {
		const count = this.failures.length;

		return `${count} transform${count === 1 ? "" : "s"} of action "${this.actionId}" failed`;
	}
}

/** @since @next */
export const causes = <E, G extends Handler.ErrorGuard>(
	error: TransformFailed<E>,
	guard: G,
): ReadonlyArray<Failure<GuardedError<G>>> =>
	error.failures.filter((failure): failure is Failure<GuardedError<G>> =>
		Schema.isSchema(guard) ? Schema.is(guard)(failure.cause) : guard(failure.cause),
	);

/** @since @next */
export type GuardedError<G> = G extends Schema.Top
	? G["Type"]
	: G extends ((cause: unknown) => cause is infer E)
		? E
		: never;

/** @since @next */
export const WriteStatus = Schema.Literals(["not-written", "unknown"]);

/**
 * `"not-written"` means the original is unchanged.
 *
 * @since @next
 */
export type WriteStatus = typeof WriteStatus.Type;

/**
 * `pendingPaths` were not attempted. A file that changed since it was read fails here
 * before any file is replaced. Nothing is rolled back.
 *
 * @since @next
 */
export class WriteFailed extends Schema.TaggedError<
	WriteFailed,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/WriteFailed", {
	actionId: Schema.String,
	root: Schema.String,
	writtenPaths: Schema.Array(Schema.String),
	failed: Schema.Struct({
		path: Schema.String,
		status: WriteStatus,
		reason: Schema.String,
		cause: Schema.optionalKey(Schema.Unknown),
	}),
	pendingPaths: Schema.Array(Schema.String),
}) {
	override get message() {
		return `Writing ${this.failed.path} for action "${this.actionId}" failed: ${this.failed.reason}`;
	}
}

/** @since @next */
export const ReadReason = Schema.Literals(["pattern", "link", "unreadable", "changed"]);

/**
 * `"pattern"` covers absolute patterns, `..` segments, and matches outside the root.
 * `"changed"` means the file changed while the compiler loaded it.
 *
 * @since @next
 */
export type ReadReason = typeof ReadReason.Type;

/**
 * No transform ran.
 *
 * @since @next
 */
export class ReadFailed extends Schema.TaggedError<ReadFailed, { readonly brand: unique symbol }>()(
	"@deltafold/typescript/ReadFailed",
	{
		actionId: Schema.String,
		root: Schema.String,
		path: Schema.String,
		reason: ReadReason,
		cause: Schema.optionalKey(Schema.Unknown),
	},
) {
	override get message() {
		return `Reading ${this.path} for action "${this.actionId}" failed (${this.reason})`;
	}
}

/** @since @next */
export const CompilerStage = Schema.Literals(["snapshot", "request"]);

/** @since @next */
export type CompilerStage = typeof CompilerStage.Type;

/**
 * Nothing restarts the compiler after it fails.
 *
 * @since @next
 */
export class CompilerFailed extends Schema.TaggedError<
	CompilerFailed,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/CompilerFailed", {
	actionId: Schema.String,
	root: Schema.String,
	stage: CompilerStage,
	cause: Schema.Unknown,
}) {
	override get message() {
		return `The TypeScript compiler failed during ${this.stage} for action "${this.actionId}"`;
	}
}

/** @since @next */
export type Errors<E> = TransformFailed<E> | WriteFailed | ReadFailed | CompilerFailed;
