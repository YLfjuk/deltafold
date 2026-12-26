import { ByteSize, Effect, FileSystem, Layer, Option, PlatformError } from "effect";

const notFound = (method: string, path: string) =>
	PlatformError.systemError({
		_tag: "NotFound",
		module: "FileSystem",
		method,
		pathOrDescriptor: path,
	});

const info = (type: FileSystem.File.Type): FileSystem.File.Info => ({
	type,
	mtime: Option.none(),
	atime: Option.none(),
	birthtime: Option.none(),
	dev: 0n,
	ino: Option.none(),
	mode: 0o644,
	nlink: Option.none(),
	uid: Option.none(),
	gid: Option.none(),
	rdev: Option.none(),
	// ByteSize has no stable constructor.
	// @effect-diagnostics-next-line unstableApiUsage:off
	size: ByteSize.zero,
	blksize: Option.none(),
	blocks: Option.none(),
});

/** A case-sensitive, empty file system. File paths imply their directories. */
export const memoryFs = () => {
	const files = new Map<string, Uint8Array>();
	const contents = (method: string, path: string) =>
		Effect.suspend(() => {
			const found = files.get(path);

			return found === undefined
				? Effect.fail(notFound(method, path))
				: Effect.succeed(found);
		});
	const children = (path: string) => {
		const prefix = `${path.replace(/\/+$/, "")}/`;
		const entries = new Map<string, FileSystem.File.Type>();

		for (const key of files.keys()) {
			if (!key.startsWith(prefix)) continue;

			const [name = "", ...rest] = key.slice(prefix.length).split("/");
			entries.set(name, rest.length === 0 ? "File" : "Directory");
		}

		return entries;
	};
	const typeOf = (method: string, path: string) =>
		Effect.suspend(() => {
			if (files.has(path)) return Effect.succeed<FileSystem.File.Type>("File");

			return children(path).size > 0
				? Effect.succeed<FileSystem.File.Type>("Directory")
				: Effect.fail(notFound(method, path));
		});

	const fs = FileSystem.make({
		...FileSystem.makeNoop({}),
		stat: (path) => Effect.map(typeOf("stat", path), info),
		realPath: (path) => Effect.as(typeOf("realPath", path), path),
		readLink: (path) => Effect.fail(notFound("readLink", path)),
		readDirectoryEntries: (path) =>
			Effect.sync(() => [...children(path)].map(([name, type]) => ({ name, type }))),
		readFile: (path) => contents("readFile", path),
		writeFile: (path, data) =>
			Effect.sync(() => {
				files.set(path, data);
			}),
		makeDirectory: () => Effect.void,
		chmod: () => Effect.void,
		rename: (from, to) =>
			Effect.map(contents("rename", from), (found) => {
				files.delete(from);
				files.set(to, found);
			}),
		remove: (path) =>
			Effect.sync(() => {
				files.delete(path);
			}),
	});

	return { files, layer: Layer.succeed(FileSystem.FileSystem, fs) };
};
