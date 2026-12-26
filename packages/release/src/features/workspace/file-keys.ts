import { Effect, Equal, Option } from "effect";
import type { FileSystem } from "effect";

import type { Paths } from "./paths.ts";

/**
 * Keys that two paths have in common when they reach the same file. Links to a directory
 * share the real path, and hard links share only the inode. A missing file has no keys.
 */
export type FileKeys = ReadonlyArray<string>;

export const fileKeys = (fs: FileSystem.FileSystem, location: Paths, path: string) =>
	Effect.gen(function* () {
		const fsPath = location.toFs(path);

		if (!(yield* fs.exists(fsPath))) return [];

		const realPath = yield* fs.realPath(fsPath);
		const { dev, ino } = yield* fs.stat(fsPath);

		// A file system without inodes reports none, or 0 for every file.
		return Option.match(ino, {
			onNone: () => [realPath],
			onSome: (inode) => (inode === 0n ? [realPath] : [realPath, `${dev}:${inode}`]),
		});
	});

/** The paths that no longer reach the file they reached when `recorded` was made. */
export const movedFiles = (
	fs: FileSystem.FileSystem,
	location: Paths,
	recorded: ReadonlyMap<string, FileKeys>,
) =>
	Effect.filter([...recorded], ([path, keys]) =>
		Effect.map(fileKeys(fs, location, path), (found) => !Equal.equals(found, keys)),
	).pipe(Effect.map((moved) => moved.map(([path]) => path)));
