import { Effect, FileSystem } from "effect";

import type { Files } from "./release-workspace.ts";
import { workspaceFiles } from "./release-workspace.ts";

export const write = (root: string, files: Files) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;

		for (const [path, text] of Object.entries(files)) {
			const target = `${root}/${path}`;
			yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
			yield* fs.writeFileString(target, text);
		}
	}).pipe(Effect.orDie);

/** The base workspace in a temporary directory. */
export const fixture = (files: Files) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* (
			fs
				.makeTempDirectoryScoped({ prefix: "deltafold-release-" })
				// The path can be an alias, such as a short name on Windows.
				.pipe(Effect.flatMap(fs.realPath), Effect.orDie)
		);
		yield* write(root, workspaceFiles(files));

		return root;
	});
