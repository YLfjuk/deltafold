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

export class WorkspaceError extends Data.TaggedError(`${packageConfig.name}/WorkspaceError`)<{
	readonly message: string;
	readonly cause?: unknown;
}> {}

/**
 * Where shell commands run and workspace files live. Interrupting `run` cancels the
 * command, which is how the terminal implements Ctrl+C.
 */
export type WorkspaceRuntime = {
	readonly files: Effect.Effect<Files, WorkspaceError>;
	readonly writeFile: (path: string, content: string) => Effect.Effect<void, WorkspaceError>;
	readonly renamePath: (from: string, to: string) => Effect.Effect<void, WorkspaceError>;
	readonly removePath: (path: string) => Effect.Effect<void, WorkspaceError>;
	/** Runs a shell command line and returns its exit code. */
	readonly run: (command: string, terminal: Terminal) => Effect.Effect<number, WorkspaceError>;
};

export const WorkspaceRuntime = Context.Service<WorkspaceRuntime>(
	`${packageConfig.name}/WorkspaceRuntime`,
);
