import { Array as Arr, Effect, Order, Result } from "effect";
import type { FileSystem, PlatformError } from "effect";

import { StepFailed } from "../../foundation/error.ts";
import type { Reason, StepTrace } from "../../foundation/error.ts";
import type { ReleaseStep } from "../planning/index.ts";
import type { Bindings } from "./bindings.ts";
import { fileKeys } from "./file-keys.ts";
import type { FileKeys } from "./file-keys.ts";
import { alwaysSkipped, escapeGlob, globAll, literalBase, matchesGlob } from "./glob.ts";
import { dirname, join, paths } from "./paths.ts";
import type { Paths } from "./paths.ts";
import type { Snapshot } from "./resolve.ts";
import type { StagedChange, StagedGlob } from "./stage.ts";

type Entry = {
	readonly origin: ReleaseStep.File | null;
	readonly content: string;
	readonly steps: ReadonlyArray<StepTrace>;
};

type Failure = StepFailed | PlatformError.PlatformError;

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const inside = (directory: string, path: string) =>
	path.toLowerCase().startsWith(`${directory.toLowerCase()}/`);
const basename = (path: string) => path.split("/").at(-1) ?? "";

/** Outermost first. */
const ancestors = (path: string): ReadonlyArray<string> => {
	const parent = dirname(path);

	return parent === "" ? [] : [...ancestors(parent), parent];
};

export const refuse = (
	step: StepTrace,
	reason: Reason,
	message: string,
	subjects: ReadonlyArray<string>,
) =>
	new StepFailed({
		reason,
		message: `${step.step} ${step.kind}: ${message}`,
		subjects,
		step,
	});

type Kind = FileSystem.File.Type | "DeadLink" | "Missing";

/** What a path reaches. `"DeadLink"` is a link whose target is missing. */
const kindOf = (
	fs: FileSystem.FileSystem,
	location: Paths,
	path: string,
): Effect.Effect<Kind, PlatformError.PlatformError> => {
	const fsPath = location.toFs(path);

	return fs.stat(fsPath === "" ? "." : fsPath).pipe(
		Effect.map(({ type }): Kind => type),
		Effect.catchReasons("PlatformError", {
			NotFound: () =>
				Effect.map(Effect.isSuccess(fs.readLink(fsPath)), (isLink): Kind =>
					isLink ? "DeadLink" : "Missing",
				),
			// On POSIX this is a path below a file, or something wrong, such as a link cycle.
			BadResource: (_, error) =>
				path === ""
					? Effect.fail(error)
					: Effect.flatMap(kindOf(fs, location, dirname(path)), (parent) =>
							parent === "Directory"
								? Effect.fail(error)
								: Effect.succeed<Kind>("Missing"),
						),
		}),
	);
};

const isAbsent = (kind: Kind) => kind === "Missing" || kind === "DeadLink";

/**
 * Workspace files with edits on top. Edits stay in memory, and disk contents are read once, so
 * every step sees the same starting files. Paths are relative to the workspace root.
 */
export const makeOverlay = (
	fs: FileSystem.FileSystem,
	location: Paths,
	{
		bindings,
		snapshot,
		planned,
	}: {
		readonly bindings: Bindings;
		readonly snapshot: Snapshot;
		/** Manifests that the plan names, which may be neither registered nor in the snapshot. */
		readonly planned: ReadonlyArray<string>;
	},
) =>
	Effect.gen(function* () {
		const entries = new Map<string, Entry>();
		/** Paths on disk that an edit moved away. */
		const vacated = new Set<string>();
		const reads = new Map<string, string | null>();
		/** Files whose bytes are not UTF-8, so writing their text back would change them. */
		const undecodable = new Set<string>();
		const globs: Array<StagedGlob> = [];
		const files = new Map<string, FileKeys>();
		/** The edited path that reaches each file or new destination. */
		const pathByKey = new Map<string, string>();
		const located = new Map<string, { readonly kind: Kind; readonly keys: FileKeys }>();

		/**
		 * Finds what a path reaches. The first key is the real path. For a missing file, that is
		 * where writing to it would end up.
		 */
		const locate = (
			path: string,
		): Effect.Effect<
			{ readonly kind: Kind; readonly keys: FileKeys },
			PlatformError.PlatformError
		> =>
			Effect.gen(function* () {
				const known = located.get(path);

				if (known !== undefined) return known;

				const kind = yield* kindOf(fs, location, path);
				const fsPath = location.toFs(path);
				let keys: FileKeys;

				if (!isAbsent(kind))
					keys =
						kind === "Directory"
							? [join(yield* fs.realPath(fsPath === "" ? "." : fsPath))]
							: yield* fileKeys(fs, location, path);
				else if (path === "") keys = [fsPath];
				else keys = [join((yield* locate(dirname(path))).keys[0] ?? "", basename(path))];

				const found = { kind, keys };
				located.set(path, found);

				return found;
			});
		const realRoot = (yield* locate("")).keys[0] ?? "";
		const root = paths({ root: realRoot });
		const bound = [...bindings.packages.values()];
		const manifests = new Set([
			...bound.map(({ files: { manifest } }) => manifest),
			...(snapshot.manifestFiles?.keys() ?? []),
			...planned.flatMap((given) => {
				const path = location.fromRoot(given);

				return typeof path === "string" ? [path] : [];
			}),
		]);
		const versionDirectories = [...new Set(bound.map(({ files: { versions } }) => versions))];
		/** The manifest or versions directory that each protected file belongs to. */
		const protectedKeys = new Map<string, string>();

		for (const manifest of manifests) {
			const recorded = snapshot.manifestFiles?.get(manifest) ?? [];

			for (const key of [...recorded, ...(yield* locate(manifest)).keys])
				protectedKeys.set(key, manifest);
		}

		for (const directory of versionDirectories) {
			const versions = yield* globAll(fs, location, [`${escapeGlob(directory)}/**`], []);

			for (const path of [directory, ...versions]) {
				for (const key of (yield* locate(path)).keys) protectedKeys.set(key, directory);
			}
		}

		const locateInside = (step: StepTrace, path: string) =>
			Effect.gen(function* () {
				const found = yield* locate(path);

				if (typeof root.fromRoot(found.keys[0] ?? "") === "string") return found;

				return yield* refuse(
					step,
					"OutsideWorkspace",
					`${path} leads outside the workspace.`,
					[path],
				);
			});

		/** Refuses a path when an earlier step edited the same file by another one. */
		const refuseAlias = (
			step: StepTrace,
			path: string,
			{ kind, keys }: { readonly kind: Kind; readonly keys: FileKeys },
		) => {
			const alias = [...pathByKey].find(
				([key, other]) =>
					other !== path &&
					keys.some((own) => (isAbsent(kind) ? same(own, key) : own === key)),
			)?.[1];

			return alias === undefined
				? Effect.void
				: refuse(
						step,
						"PathConflict",
						`${path} and ${alias} are the same file, and an earlier step edited ${alias}. Use one path for both.`,
						[path, alias],
					);
		};

		const disk = (path: string, kind: Kind) =>
			Effect.gen(function* () {
				const known = reads.get(path);

				if (known !== undefined) return known;

				if (isAbsent(kind)) {
					reads.set(path, null);

					return null;
				}

				const bytes = yield* fs.readFile(location.toFs(path));
				const text = Result.getOrElse(
					Result.try(() => strictDecoder.decode(bytes)),
					() => {
						undecodable.add(path);

						return decoder.decode(bytes);
					},
				);
				reads.set(path, text);

				return text;
			});

		const read = (step: StepTrace, path: string) =>
			Effect.gen(function* () {
				const entry = entries.get(path);

				if (entry !== undefined) return entry.content;

				if (vacated.has(path)) return null;

				const found = yield* locateInside(step, path);
				yield* refuseAlias(step, path, found);

				return yield* disk(path, found.kind);
			});

		/**
		 * The other paths by which a pattern reaches edited files. Reading one is refused, so a
		 * step cannot miss an edit made by another path.
		 */
		const aliasesIn = (directories: ReadonlySet<string>) =>
			Effect.gen(function* () {
				const aliases: Array<string> = [];

				for (const directory of directories) {
					const { kind, keys } = yield* locate(directory);
					const [real = ""] = keys;

					if (kind !== "Directory") continue;

					for (const path of entries.keys()) {
						const [target = ""] = files.get(path) ?? [];

						if (inside(real, target))
							aliases.push(join(directory, target.slice(real.length + 1)));
					}
				}

				return aliases;
			});

		const select = (
			step: StepTrace,
			patterns: ReadonlyArray<string>,
			excluded: ReadonlyArray<string>,
		) =>
			Effect.gen(function* () {
				const exclude = [...excluded, ...alwaysSkipped];
				const found = yield* globAll(fs, location, patterns, exclude);
				const matched: Array<string> = [];
				// `**` also matches directories, and a link can lead nowhere.
				const except: Array<string> = [];

				for (const path of found) {
					const { kind } = yield* locate(path);

					if (kind === "Directory" || isAbsent(kind)) {
						except.push(path);
						continue;
					}

					yield* locateInside(step, path);
					matched.push(path);
				}

				const aliases = yield* aliasesIn(
					new Set([...patterns.map(literalBase), ...found.map(dirname)]),
				);
				const staged = [...entries.keys(), ...aliases].filter((path) =>
					matchesGlob(path, patterns, exclude),
				);
				const selected = Arr.sort(
					[...new Set([...matched, ...staged])].filter(
						(path) => entries.has(path) || !vacated.has(path),
					),
					Order.String,
				);
				globs.push({ pattern: patterns, exclude, except, matched, selected });

				return selected;
			});

		/** Refuses a path that steps must not write, and claims the file it reaches. */
		const claim = (step: StepTrace, path: string): Effect.Effect<void, Failure> =>
			Effect.gen(function* () {
				if (files.has(path)) return undefined;

				const found = yield* locateInside(step, path);
				const { keys } = found;
				const [real = ""] = keys;
				const manifest =
					[...manifests].find((candidate) => same(candidate, path)) ??
					keys
						.map((key) => protectedKeys.get(key))
						.find((owner) => owner !== undefined && manifests.has(owner));

				if (manifest !== undefined) {
					return yield* refuse(
						step,
						"ProtectedPath",
						`${path} is a manifest that the release manages.`,
						[path, manifest],
					);
				}

				let versions = keys
					.map((key) => protectedKeys.get(key))
					.find((owner) => owner !== undefined);

				for (const directory of versionDirectories) {
					const [realDirectory = ""] = (yield* locate(directory)).keys;

					// A file in place of a parent would also leave no room for the directory.
					for (const [outer, inner] of [
						[directory, path],
						[realDirectory, real],
					] as const)
						if (same(outer, inner) || inside(outer, inner) || inside(inner, outer))
							versions ??= directory;
				}

				if (versions !== undefined) {
					return yield* refuse(
						step,
						"ProtectedPath",
						`${path} is or would replace part of ${versions}, which holds generated versions.`,
						[path, versions],
					);
				}

				yield* refuseAlias(step, path, found);

				for (const key of keys) pathByKey.set(key, path);

				files.set(path, keys);

				return undefined;
			});

		/** Refuses a path that is taken, or that cannot hold a file. */
		const reserve = (
			step: StepTrace,
			path: string,
			from?: string,
		): Effect.Effect<void, Failure> =>
			Effect.gen(function* () {
				const conflict = (message: string, ...others: ReadonlyArray<string>) =>
					refuse(step, "PathConflict", `${path} ${message}`, [path, ...others]);

				if (path === "" || /[:\0]/.test(path))
					return yield* refuse(step, "InvalidStep", `"${path}" cannot name a file.`, [
						path,
					]);

				const edited = new Set([...entries.keys(), ...(from === undefined ? [] : [from])]);

				for (const other of [...edited, ...vacated]) {
					if (other !== path && same(other, path))
						return yield* conflict(`differs from ${other} only in letter case.`, other);
				}

				for (const other of edited) {
					if (inside(other, path) || inside(path, other))
						return yield* conflict(`cannot exist beside the file ${other}.`, other);
				}

				if (entries.has(path)) return yield* conflict("already exists.");

				for (const part of [...ancestors(path), path]) {
					const parent = dirname(part);
					const name = basename(part);
					const fsParent = location.toFs(parent);
					const names = yield* fs.readDirectory(fsParent === "" ? "." : fsParent);
					const variant = names.find((other) => other !== name && same(other, name));

					if (variant !== undefined && (part === path || !names.includes(name))) {
						const other = join(parent, variant);

						return yield* conflict(`differs from ${other} only in letter case.`, other);
					}

					const { kind } = yield* locate(part);

					if (kind === "Missing") break;

					if (kind === "DeadLink")
						return yield* conflict(
							part === path
								? "is a link to nothing."
								: `is inside ${part}, a link to nothing.`,
							part,
						);

					if (part === path) {
						if (!vacated.has(path)) return yield* conflict("already exists.");
					} else if (kind !== "Directory") {
						return yield* conflict(`cannot be inside the file ${part}.`, part);
					}
				}

				yield* claim(step, path);
				yield* disk(path, (yield* locate(path)).kind);

				return undefined;
			});

		const create = (step: StepTrace, path: string, content: string) =>
			Effect.gen(function* () {
				yield* reserve(step, path);
				entries.set(path, { origin: null, content, steps: [step] });
			});

		/** Does nothing when the file already has this path and content. */
		const update = (step: StepTrace, from: ReleaseStep.File, to: ReleaseStep.File) =>
			Effect.gen(function* () {
				if (from.path === to.path && from.content === to.content) return undefined;

				const entry = entries.get(from.path);

				if (entry === undefined) {
					if (undecodable.has(from.path)) {
						return yield* refuse(
							step,
							"UnreadableText",
							`${from.path} is not UTF-8 text.`,
							[from.path],
						);
					}

					yield* claim(step, from.path);
				}

				if (from.path !== to.path) yield* reserve(step, to.path, from.path);

				const origin = entry === undefined ? from : entry.origin;

				if (from.path !== to.path) {
					entries.delete(from.path);

					if (origin?.path === from.path) vacated.add(from.path);
				}

				if (origin?.path === to.path) vacated.delete(to.path);

				entries.set(to.path, {
					origin,
					content: to.content,
					steps: [...(entry?.steps ?? []), step],
				});

				return undefined;
			});

		const changes = (): ReadonlyArray<StagedChange> =>
			Arr.sort(
				[...entries]
					.map(([path, { origin, content, steps }]) => ({
						before: origin,
						after: { path, content },
						steps,
					}))
					.filter(
						({ before, after }) =>
							before?.path !== after.path || before.content !== after.content,
					),
				Order.mapInput(Order.String, ({ after }: StagedChange) => after.path),
			);

		return { read, select, create, update, changes, reads, globs, files };
	});
