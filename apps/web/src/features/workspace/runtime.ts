import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { packageConfig } from "@/configs/package";

/** Workspace files keyed by path relative to the workspace root. */
export type Files = ReadonlyMap<string, string>;

export type Terminal = {
	readonly write: (text: string) => Effect.Effect<void>;
	/** Waits for the next line the user enters, without its line break. */
	readonly readLine: Effect.Effect<string>;
};

export class WorkspaceError extends Schema.TaggedError<
	WorkspaceError,
	{ readonly brand: unique symbol }
>()(`${packageConfig.name}/WorkspaceError`, {
	message: Schema.String,
	cause: Schema.optionalKey(Schema.Unknown),
}) {}

/** Interrupting `run` cancels the command, which is how the terminal implements Ctrl+C. */
export type WorkspaceRuntime = {
	readonly files: Effect.Effect<Files, WorkspaceError>;
	readonly writeFile: (path: string, content: string) => Effect.Effect<void, WorkspaceError>;
	readonly renamePath: (from: string, to: string) => Effect.Effect<void, WorkspaceError>;
	readonly removePath: (path: string) => Effect.Effect<void, WorkspaceError>;
	readonly run: (command: string, terminal: Terminal) => Effect.Effect<number, WorkspaceError>;
};

export const WorkspaceRuntime = Context.Service<WorkspaceRuntime>(
	`${packageConfig.name}/WorkspaceRuntime`,
);
