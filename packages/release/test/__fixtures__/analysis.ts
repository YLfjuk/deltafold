import { Context, Effect, Layer } from "effect";
import { API } from "typescript/async";

import type { AnalyzeOptions } from "../../src/features/analysis/index.ts";
import { analyze } from "../../src/features/analysis/index.ts";
import type { MemoryWorkspace } from "./memory-workspace.ts";
import { root, warmUp, workspaceOn } from "./memory-workspace.ts";
import type { Files } from "./release-workspace.ts";
import { packages } from "./release-workspace.ts";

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
		).pipe(Effect.tap((api) => Effect.promise(() => Effect.runPromise(warmUp(api))))),
	);
}

/** The base workspace in memory, on the compiler process of the test file. */
export const memoryWorkspace = (
	files: Files,
	unlisted?: ReadonlySet<string>,
): MemoryWorkspace<CompilerProcess> => workspaceOn(CompilerProcess, files, unlisted);

type Analyzed = ReturnType<typeof analyze>;

export const analyzeFiles = (
	files: Files,
	options: AnalyzeOptions = { packages },
): Effect.Effect<Effect.Success<Analyzed>, Effect.Error<Analyzed>, CompilerProcess> => {
	const memory = memoryWorkspace(files);

	// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
	return Effect.provide(analyze(options), memory.layer);
};
