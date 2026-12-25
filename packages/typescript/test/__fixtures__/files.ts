import type { Scope } from "effect";
import { Effect, FileSystem } from "effect";

type Files = Readonly<Record<string, string>>;

/** Writes `files` under a new temporary directory and returns its path. */
export const fixture = (
	files: Files,
): Effect.Effect<string, never, Scope.Scope | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = (yield* fs.makeTempDirectoryScoped({
			prefix: "deltafold-typescript-",
		})).replaceAll("\\", "/");
		yield* writeFiles(root, files);

		return root;
	}).pipe(Effect.orDie);

export const writeFiles = (root: string, files: Files) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;

		for (const [path, text] of Object.entries(files)) {
			const target = `${root}/${path}`;
			yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
			yield* fs.writeFileString(target, text);
		}
	}).pipe(Effect.orDie);

export const readFiles = (root: string, paths: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const entries: Array<[string, string]> = [];
		// Effect's readFileString drops a byte order mark; decode the bytes to keep it.
		const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

		for (const path of paths)
			entries.push([path, decoder.decode(yield* fs.readFile(`${root}/${path}`))]);

		return Object.fromEntries(entries);
	}).pipe(Effect.orDie);

/** Lists every file under `root`, including temporary files. */
export const listFiles = (root: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;

		return (yield* fs.readDirectory(root, { recursive: true })).map((path) =>
			path.replaceAll("\\", "/"),
		);
	}).pipe(Effect.orDie);
