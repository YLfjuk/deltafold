import { Effect } from "effect";

import { WorkspaceError, WorkspaceRuntime } from "./runtime";

export const readFiles = Effect.gen(function* () {
	const workspace = yield* WorkspaceRuntime;
	return yield* workspace.files;
});

export const writeFile = (path: string, contents: string) =>
	Effect.gen(function* () {
		const workspace = yield* WorkspaceRuntime;
		yield* workspace.writeFile(path, contents);
	});

export const renamePath = (from: string, to: string) =>
	Effect.gen(function* () {
		const workspace = yield* WorkspaceRuntime;
		yield* workspace.renamePath(from, to);
	});

export const removePath = (path: string) =>
	Effect.gen(function* () {
		const workspace = yield* WorkspaceRuntime;
		yield* workspace.removePath(path);
	});

export function errorMessage(error: unknown, fallback: string): string {
	return error instanceof WorkspaceError ? error.message : fallback;
}
