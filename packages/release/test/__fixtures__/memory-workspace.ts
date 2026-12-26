import { Effect, Layer, Path } from "effect";
import type { API } from "typescript/async";
import { createFileSystemLayer } from "typescript/fs";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths } from "../../src/features/analysis/index.ts";
import { memoryFs } from "./memory-fs.ts";
import type { Files } from "./release-workspace.ts";
import { change, draft, linkTargetOf, packages, workspaceFiles } from "./release-workspace.ts";

export const root = "/workspace";

export type MemoryWorkspace<R> = {
	readonly files: Map<string, string>;
	readonly opened: () => number;
	readonly layer: Layer.Layer<TypeScript.Workspace, never, R>;
};

/** The base workspace in memory. Changes to `files` reach the next read and snapshot. */
export const workspaceOn = <R>(
	compilerProcess: Effect.Effect<API, never, R>,
	files: Files,
	unlisted?: ReadonlySet<string>,
): MemoryWorkspace<R> => {
	const all = workspaceFiles(files);
	const links = new Map<string, string>();

	for (const [path, text] of Object.entries(all)) {
		const target = linkTargetOf(text);

		if (target !== undefined) links.set(`${root}/${path}`, `${root}/${target}`);
	}

	const memory = memoryFs(
		Object.fromEntries(
			Object.entries(all).map(([path, text]) => [
				`${root}/${path}`,
				all[linkTargetOf(text) ?? path] ?? text,
			]),
		),
		{ links, ...(unlisted !== undefined && { unlisted }) },
	);
	let opened = 0;
	const compiler = Layer.effect(
		TypeScript.Compiler,
		Effect.map(compilerProcess, (api) =>
			TypeScript.Compiler.of({
				open: (requested) =>
					Effect.acquireRelease(
						Effect.promise(() => {
							opened++;

							return api.createSnapshot({
								openFiles: requested.map(({ path }) => path),
								// A layer finds the default libraries on disk.
								fileSystem: createFileSystemLayer([...memory.files]),
							});
						}),
						(snapshot) => Effect.promise(() => snapshot.dispose()),
					).pipe(
						Effect.map((snapshot) => ({
							snapshot,
							compilerPath: (path: string) => path,
						})),
					),
			}),
		),
	);

	return {
		files: memory.files,
		opened: () => opened,
		layer: TypeScript.layer({ root }).pipe(
			Layer.provide(Layer.mergeAll(compiler, Path.layer, memory.layer)),
		),
	};
};

/**
 * Runs one whole analysis. The first one in a test file takes seconds on a busy machine, so
 * it must not count against the first test.
 */
export const warmUp = (api: API) => {
	const workspace = workspaceOn(Effect.succeed(api), {
		".deltafold/changes/a.ts": `import { ProjectChange } from "../change.ts";\nexport const item = ${change("a")};\n`,
		".deltafold/drafts/next.ts": draft(
			"{ package: widgets, changes: [item] }",
			'import { item } from "../changes/a.ts";',
		),
	});

	return Effect.gen(function* () {
		const { evidence } = yield* analyze({ packages });
		yield* changedPaths(yield* TypeScript.Workspace, evidence);
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the workspace exists only for this run
		Effect.provide(workspace.layer),
	);
};

/** Runs `warmUp` on a compiler process of its own. */
export const warmUpProcess = async (start: () => API) => {
	const api = start();

	try {
		await Effect.runPromise(warmUp(api));
	} finally {
		await api.close();
	}
};
