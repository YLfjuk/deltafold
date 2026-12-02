import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";

const notFound = (method: string, path: string) =>
	PlatformError.systemError({
		_tag: "NotFound",
		module: "FileSystem",
		method,
		pathOrDescriptor: path,
	});

const prefixOf = (path: string) => `${path.replace(/\/+$/, "")}/`;

const isUnder = (path: string, key: string) => key === path || key.startsWith(prefixOf(path));

/**
 * A POSIX file system held in a map of files. A directory exists when it was made or
 * when a file or directory sits under it.
 */
export const memory = (initial: Readonly<Record<string, string>>) => {
	const files = new Map(Object.entries(initial));
	const directories = new Set<string>();
	const isDirectory = (path: string) =>
		directories.has(path) ||
		[...files.keys(), ...directories].some((key) => key.startsWith(prefixOf(path)));

	const layer = Layer.merge(
		FileSystem.layerNoop({
			exists: (path) => Effect.succeed(files.has(path) || isDirectory(path)),
			readFileString: (path) => {
				const contents = files.get(path);

				return contents === undefined
					? Effect.fail(notFound("readFileString", path))
					: Effect.succeed(contents);
			},
			writeFileString: (path, data) =>
				Effect.sync(() => {
					files.set(path, data);
				}),
			makeDirectory: (path) =>
				Effect.sync(() => {
					directories.add(path.replace(/\/+$/, ""));
				}),
			readDirectory: (path, options) => {
				if (!isDirectory(path)) return Effect.fail(notFound("readDirectory", path));
				const prefix = prefixOf(path);
				const entries = new Set<string>();
				for (const key of [...files.keys(), ...directories]) {
					if (!key.startsWith(prefix)) continue;
					const segments = key.slice(prefix.length).split("/");
					const depth = options?.recursive === true ? segments.length : 1;
					for (let i = 1; i <= depth; i++) entries.add(segments.slice(0, i).join("/"));
				}

				return Effect.succeed([...entries]);
			},
			remove: (path) =>
				Effect.sync(() => {
					// Deleting the current entry does not disturb Map and Set iteration.
					for (const key of files.keys()) if (isUnder(path, key)) files.delete(key);
					for (const key of directories) if (isUnder(path, key)) directories.delete(key);
				}),
		}),
		Path.layer,
	);

	return { files, layer };
};

/** The files under `dir`, keyed by their path relative to it. */
export const filesUnder = (files: ReadonlyMap<string, string>, dir: string) =>
	Object.fromEntries(
		[...files].flatMap(([path, contents]) =>
			path.startsWith(`${dir}/`) ? [[path.slice(dir.length + 1), contents]] : [],
		),
	);
