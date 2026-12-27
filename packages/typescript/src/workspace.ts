import type { Scope } from "effect";
import {
	Array as Arr,
	Context,
	Effect,
	FileSystem,
	Layer,
	Order,
	Path,
	PathFilter,
	RcMap,
	Semaphore,
} from "effect";

import type { CompilerUnavailable, OpenFile, Opened } from "./compiler.ts";
import { Compiler } from "./compiler.ts";
import { ReadFailed, WriteFailed } from "./errors.ts";

/** @since @next */
export type Write = {
	readonly path: string;
	/** The content the file must still have, with any byte order mark. */
	readonly expected: string;
	readonly text: string;
};

/**
 * Files under one root. Paths are root-relative and `/`-separated unless noted.
 *
 * @since @next
 */
export type Workspace = {
	/** Absolute and `/`-separated. Only a file system root, such as `/`, ends in `/`. */
	readonly root: string;
	/** Resolves `.` and `..` segments. The result can be outside the root. */
	readonly absolute: (path: string) => string;
	/** A key for comparing absolute paths, case-folded on case-insensitive file systems. */
	readonly canonical: (absolutePath: string) => string;
	/**
	 * Holds the locks until the current scope closes. `./a.ts` and `a.ts` share a lock. It
	 * takes locks in sorted order, so callers need not sort `paths`. Locks are not
	 * reentrant, so locking a path the fiber already holds waits until it is interrupted.
	 */
	readonly lock: (paths: ReadonlyArray<string>) => Effect.Effect<void, never, Scope.Scope>;
	/**
	 * Returns the matched files, sorted. It never enters `node_modules`, and fails for a
	 * link or a pattern that can leave the root. When it is not allowed to list a
	 * directory, it skips one that a wildcard reached, and fails for one that the pattern names.
	 * With `complete`, it fails for both.
	 */
	readonly match: (
		include: ReadonlyArray<string>,
		options?: { readonly complete?: boolean },
	) => Effect.Effect<ReadonlyArray<string>, ReadFailed>;
	/**
	 * The root-relative path of a file or directory after following every link, or an absolute
	 * path when that is outside the root. The root itself is `.`.
	 */
	readonly realPath: (path: string) => Effect.Effect<string, ReadFailed>;
	/** Keeps a leading byte order mark. */
	readonly read: (path: string) => Effect.Effect<string, ReadFailed>;
	/**
	 * Replaces every file through a temporary file beside it, after checking that no file
	 * differs from its `expected` text. It takes no locks.
	 */
	readonly write: (writes: ReadonlyArray<Write>) => Effect.Effect<void, WriteFailed>;
	/** The snapshot stays open until the current scope closes. */
	readonly open: (
		files: ReadonlyArray<OpenFile>,
	) => Effect.Effect<Opened, CompilerUnavailable, Scope.Scope>;
};

/** @since @next */
export const Workspace = Context.Service<Workspace>("@deltafold/typescript/Workspace");

/** Matching never selects files with this suffix. */
const temporarySuffix = ".deltafold-tmp";

const toPosix = (path: string) => path.replaceAll("\\", "/");

/** An unclosed `{` stays literal. */
const expandBraces = (pattern: string): ReadonlyArray<string> => {
	const open = pattern.indexOf("{");

	if (open === -1) return [pattern];

	const head = pattern.slice(0, open);
	const alternatives: Array<string> = [];
	let depth = 0;
	let from = open + 1;

	for (let index = open; index < pattern.length; index++) {
		const char = pattern.charAt(index);

		if (char === "{") depth++;
		else if (char === "," && depth === 1) {
			alternatives.push(pattern.slice(from, index));
			from = index + 1;
		} else if (char === "}" && --depth === 0) {
			alternatives.push(pattern.slice(from, index));
			const tail = pattern.slice(index + 1);

			return alternatives.flatMap((alternative) => expandBraces(head + alternative + tail));
		}
	}

	return expandBraces(pattern.slice(open + 1)).map((rest) => `${head}{${rest}`);
};

const escapesPath = (path: string) =>
	/^(\/|[A-Za-z]:)/.test(path) || path.split("/").includes("..");

/** `{.,}./a` stands for `../a`, so it escapes. */
const escapesRoot = (pattern: string) => expandBraces(toPosix(pattern)).some(escapesPath);

const swapCase = (text: string) =>
	Array.from(text, (char) => {
		const lower = char.toLowerCase();

		return char === lower ? char.toUpperCase() : lower;
	}).join("");

/** Keeps a leading byte order mark. */
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const errorMessage = (cause: unknown) =>
	cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

const make = (options: { readonly root: string }) =>
	Effect.gen(function* () {
		const compiler = yield* Compiler;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;

		const resolved = path.resolve(options.root);
		const realRoot = yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
		const root = toPosix(realRoot);

		// The root with its last segment in another case resolves to the root only when the
		// root's own directory ignores case.
		const leaf = path.basename(realRoot);
		const probe = path.join(path.dirname(realRoot), swapCase(leaf));
		const caseSensitive =
			probe === realRoot ||
			!(yield* fs.realPath(probe).pipe(
				Effect.map((real) => real.toLowerCase() === realRoot.toLowerCase()),
				Effect.orElseSucceed(() => false),
			));

		// Joining resolves `.` and `..` segments, so aliases of one file share a lock key.
		const absolute = (relative: string) => toPosix(path.join(root, relative));
		const canonical = (absolutePath: string) => {
			const posix = toPosix(absolutePath);

			return caseSensitive ? posix : posix.toLowerCase();
		};

		const inside = root.replace(/\/?$/, "/");
		const isInside = (absolutePath: string) =>
			canonical(absolutePath).startsWith(canonical(inside));

		const semaphores = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) });

		const lock = (paths: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const keys = Arr.sort(
					new Set(paths.map((relative) => canonical(absolute(relative)))),
					Order.String,
				);

				for (const key of keys) {
					const semaphore = yield* RcMap.get(semaphores, key);
					// Waiting for the permit stays interruptible; once taken, its release is
					// registered before anything can interrupt.
					yield* Effect.uninterruptibleMask((restore) =>
						Effect.andThen(
							restore(semaphore.take(1)),
							Effect.addFinalizer(() => semaphore.release(1)),
						),
					);
				}
			});

		const readFailed = (target: string, reason: ReadFailed["reason"]) => (cause?: unknown) =>
			new ReadFailed({ root, path: target, reason, cause });

		const match: Workspace["match"] = (include, { complete = false } = {}) =>
			Effect.gen(function* () {
				const unlisted = new Map<string, unknown>();
				// The walker behind `glob` skips such a directory, or stops at the first one that a
				// pattern names. Going on finds all of them.
				const { glob } = complete
					? FileSystem.make({
							...fs,
							readDirectoryEntries: (directory) =>
								fs.readDirectoryEntries(directory).pipe(
									Effect.catchIf(
										({ reason }) => reason._tag === "PermissionDenied",
										(cause) =>
											Effect.sync(() => {
												unlisted.set(toPosix(directory), cause);

												return [];
											}),
									),
								),
						})
					: fs;

				for (const pattern of include) {
					if (escapesRoot(pattern)) return yield* readFailed(pattern, "pattern")();
				}

				const found = new Set<string>();

				for (const pattern of include) {
					const filter = PathFilter.select([
						PathFilter.include(toPosix(pattern), { dot: false }),
						PathFilter.exclude("**/node_modules"),
					]);
					const matches = yield* glob(filter, { root: realRoot }).pipe(
						Effect.mapError(readFailed(pattern, "unreadable")),
					);

					// The walk is concurrent, so sort to report the same directory each time.
					const [denied] = Arr.sort(unlisted.keys(), Order.String);

					if (denied !== undefined)
						return yield* readFailed(
							isInside(denied) ? denied.slice(inside.length) : ".",
							"unreadable",
						)(unlisted.get(denied));

					for (const matched of matches) {
						if (!matched.endsWith(temporarySuffix)) found.add(toPosix(matched));
					}
				}

				const files: Array<string> = [];

				for (const relative of Arr.sort(found, Order.String)) {
					const target = absolute(relative);

					// Check every match too, so no pattern can reach a file outside the root.
					if (escapesPath(relative) || !isInside(target)) {
						return yield* readFailed(relative, "pattern")();
					}

					const info = yield* fs
						.stat(target)
						.pipe(Effect.mapError(readFailed(relative, "unreadable")));
					const link = yield* fs.readLink(target).pipe(
						Effect.as(true),
						Effect.orElseSucceed(() => false),
					);

					if (link) return yield* readFailed(relative, "link")();

					if (info.type === "Directory") continue;

					const real = yield* fs
						.realPath(target)
						.pipe(Effect.mapError(readFailed(relative, "unreadable")));

					if (canonical(real) !== canonical(target)) {
						return yield* readFailed(relative, "link")();
					}

					files.push(relative);
				}

				return files;
			});

		const realPath = (relative: string) =>
			fs.realPath(absolute(relative)).pipe(
				Effect.mapError(readFailed(relative, "unreadable")),
				Effect.map((real) => {
					const target = toPosix(real);

					if (canonical(target) === canonical(root)) return ".";

					return isInside(target) ? target.slice(inside.length) : target;
				}),
			);

		const readText = (target: string) =>
			Effect.map(fs.readFile(target), (bytes) => decoder.decode(bytes));

		const read = (relative: string) =>
			readText(absolute(relative)).pipe(Effect.mapError(readFailed(relative, "unreadable")));

		const write = (writes: ReadonlyArray<Write>) => {
			const staged = writes.map((entry, index) => {
				const target = absolute(entry.path);
				const slash = target.lastIndexOf("/");
				const random = Math.random().toString(36).slice(2, 10);
				const temporary = `${target.slice(0, slash)}/.${target.slice(slash + 1)}.${random}${temporarySuffix}`;

				return { ...entry, index, target, temporary };
			});

			// A failure before the first rename leaves every original unchanged, so every
			// other file is still pending. While renaming, only later files are.
			const failed = (
				entry: (typeof staged)[number],
				phase: "staging" | "renaming",
				reason: string,
				written: ReadonlyArray<string>,
				cause?: unknown,
			) =>
				new WriteFailed({
					root,
					writtenPaths: written,
					failed: {
						path: entry.path,
						status: phase === "staging" ? "not-written" : "unknown",
						reason,
						cause,
					},
					pendingPaths: staged.flatMap((other) =>
						(
							phase === "staging"
								? other.index !== entry.index
								: other.index > entry.index
						)
							? [other.path]
							: [],
					),
				});

			const cleanup = Effect.forEach(staged, ({ temporary }) =>
				fs.remove(temporary).pipe(Effect.ignore),
			);

			return Effect.gen(function* () {
				for (const entry of staged) {
					yield* fs.writeFileString(entry.temporary, entry.text).pipe(
						Effect.andThen(
							fs.stat(entry.target).pipe(
								Effect.flatMap((info) =>
									fs.chmod(entry.temporary, info.mode & 0o7777),
								),
								Effect.ignore,
							),
						),
						Effect.mapError((cause) =>
							failed(
								entry,
								"staging",
								`Could not write a temporary file: ${errorMessage(cause)}`,
								[],
								cause,
							),
						),
					);
				}

				// Check every original before renaming any, so a conflict replaces nothing.
				for (const entry of staged) {
					const current = yield* readText(entry.target).pipe(
						Effect.mapError((cause) =>
							failed(
								entry,
								"staging",
								`Could not read the file: ${errorMessage(cause)}`,
								[],
								cause,
							),
						),
					);

					if (current !== entry.expected) {
						return yield* failed(
							entry,
							"staging",
							"The file changed after it was read",
							[],
						);
					}
				}

				const written: Array<string> = [];

				for (const entry of staged) {
					yield* fs
						.rename(entry.temporary, entry.target)
						.pipe(
							Effect.mapError((cause) =>
								failed(
									entry,
									"renaming",
									`Could not replace the file: ${errorMessage(cause)}`,
									written,
									cause,
								),
							),
						);
					written.push(entry.path);
				}

				return written;
			}).pipe(Effect.asVoid, Effect.ensuring(cleanup), Effect.uninterruptible);
		};

		const open = (files: ReadonlyArray<OpenFile>) =>
			Effect.map(
				compiler.open(
					files.map((file) => ({ path: absolute(file.path), text: file.text })),
				),
				({ snapshot, compilerPath }): Opened => ({
					snapshot,
					compilerPath: (relative) => compilerPath(absolute(relative)),
				}),
			);

		return {
			root,
			absolute,
			canonical,
			lock,
			match,
			realPath,
			read,
			write,
			open,
		} satisfies Workspace;
	});

/**
 * Provides `Workspace` on any file system and compiler. A relative `root` resolves
 * through the `Path` service.
 *
 * @since @next
 */
export const layer = (options: {
	readonly root: string;
}): Layer.Layer<Workspace, never, Compiler | FileSystem.FileSystem | Path.Path> =>
	Layer.effect(Workspace, make(options));
