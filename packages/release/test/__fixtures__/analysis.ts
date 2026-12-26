import { Context, Effect, Layer, Path } from "effect";
import { API } from "typescript/async";
import { createFileSystemLayer } from "typescript/fs";

import { TypeScript } from "@deltafold/typescript";
import type { AnalyzeOptions } from "../../src/features/analysis/index.ts";
import { analyze } from "../../src/features/analysis/index.ts";
import { memoryFs } from "./memory-fs.ts";
import type { Files } from "./release-workspace.ts";
import { packages, workspaceFiles } from "./release-workspace.ts";
import { root, warmUp } from "./warm-up.ts";

export { root };

/** One compiler process for all tests of a file. */
export class CompilerProcess extends Context.Service<CompilerProcess, API>()(
	"@deltafold/release/test/CompilerProcess",
) {
	static readonly layer = Layer.effect(
		CompilerProcess,
		Effect.acquireRelease(
			Effect.sync(() => new API({ cwd: root })),
			(api) => Effect.promise(() => api.close()),
		).pipe(Effect.tap((api) => Effect.promise(() => warmUp(api)))),
	);
}

/** The base workspace in memory. Changes to `files` reach the next read and snapshot. */
export const memoryWorkspace = (files: Files) => {
	const memory = memoryFs(
		Object.fromEntries(
			Object.entries(workspaceFiles(files)).map(([path, text]) => [`${root}/${path}`, text]),
		),
	);
	let opened = 0;
	const compiler = Layer.effect(
		TypeScript.Compiler,
		Effect.map(CompilerProcess, (api) =>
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

export const analyzeFiles = (files: Files, options: AnalyzeOptions = { packages }) => {
	const memory = memoryWorkspace(files);

	// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
	return Effect.provide(analyze(options), memory.layer);
};
