import type { Effect, Scope } from "effect";
import { Context, Schema } from "effect";
import type { Snapshot } from "typescript/async";

/** @since @next */
export type OpenFile = {
	/** Absolute for `Compiler.open` and root-relative for `Workspace.open`. `/`-separated. */
	readonly path: string;
	/** Has no byte order mark. */
	readonly text: string;
};

/** @since @next */
export type Opened = {
	readonly snapshot: Snapshot;
	/**
	 * The name the snapshot has for the `path` of an opened file. It can differ from the
	 * file's own name, such as a `.json` name for a `.jsonc` file.
	 */
	readonly compilerPath: (path: string) => string;
};

/**
 * Nothing restarts the compiler after it fails.
 *
 * @since @next
 */
export class CompilerUnavailable extends Schema.TaggedError<
	CompilerUnavailable,
	{ readonly brand: unique symbol }
>()("@deltafold/typescript/CompilerUnavailable", { cause: Schema.Unknown }) {
	override get message() {
		return "The TypeScript compiler could not open a snapshot";
	}
}

/** @since @next */
export type Compiler = {
	/** The snapshot stays open until the current scope closes. */
	readonly open: (
		files: ReadonlyArray<OpenFile>,
	) => Effect.Effect<Opened, CompilerUnavailable, Scope.Scope>;
};

/** @since @next */
export const Compiler = Context.Service<Compiler>("@deltafold/typescript/Compiler");
