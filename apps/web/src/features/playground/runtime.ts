import { Context, Data } from "effect";
import type { Effect } from "effect";

import { packageConfig } from "@/configs/package";

/** Workspace files keyed by path relative to the workspace root. */
export type Files = ReadonlyMap<string, string>;

/** The terminal a running command talks to. */
export type Terminal = {
	readonly write: (text: string) => Effect.Effect<void>;
	/** Waits for the next line the user enters, without its line break. */
	readonly readLine: Effect.Effect<string>;
};

export class PlaygroundError extends Data.TaggedError(`${packageConfig.name}/PlaygroundError`)<{
	readonly message: string;
	readonly cause?: unknown;
}> {}

/**
 * Where playground commands run and workspace files live. Interrupting `run` cancels the
 * command, which is how the terminal implements Ctrl+C.
 */
export type PlaygroundRuntime = {
	readonly files: Effect.Effect<Files, PlaygroundError>;
	readonly writeFile: (path: string, content: string) => Effect.Effect<void, PlaygroundError>;
	readonly renamePath: (from: string, to: string) => Effect.Effect<void, PlaygroundError>;
	readonly removePath: (path: string) => Effect.Effect<void, PlaygroundError>;
	/** Runs a shell command line and returns its exit code. */
	readonly run: (command: string, terminal: Terminal) => Effect.Effect<number, PlaygroundError>;
};

export const PlaygroundRuntime = Context.Service<PlaygroundRuntime>(
	`${packageConfig.name}/PlaygroundRuntime`,
);
