import { Schema } from "effect";

/** @since @next */
export const ReadReason = Schema.Literals(["pattern", "link", "unreadable"]);

/**
 * `"pattern"` covers absolute patterns, `..` segments, and matches outside the root.
 *
 * @since @next
 */
export type ReadReason = typeof ReadReason.Type;

/** @since @next */
export class ReadFailed extends Schema.TaggedError<ReadFailed, { readonly brand: unique symbol }>()(
	"@deltafold/typescript/ReadFailed",
	{
		root: Schema.String,
		path: Schema.String,
		reason: ReadReason,
		cause: Schema.optionalKey(Schema.Unknown),
	},
) {
	override get message() {
		return `Reading ${this.path} failed (${this.reason})`;
	}
}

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
		return `Writing ${this.failed.path} failed: ${this.failed.reason}`;
	}
}
