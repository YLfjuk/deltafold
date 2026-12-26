import { Array as Arr, Effect, Order } from "effect";
import type { FileSystem, PlatformError } from "effect";

import { StepFailed } from "../../foundation/error.ts";
import type { Reason, StepTrace } from "../../foundation/error.ts";
import type { ReleaseStep } from "../planning/index.ts";
import type { Bindings } from "./bindings.ts";
import { fileKeys } from "./file-keys.ts";
import type { FileKeys } from "./file-keys.ts";
import { globAll, matchesGlob } from "./glob.ts";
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

const skipped = ["**/node_modules", "**/.git"];
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const inside = (directory: string, path: string) =>
	path.toLowerCase().startsWith(`${directory.toLowerCase()}/`);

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

/** What a path reaches. `"DeadLink"` is a link whose target is missing. */
const kindOf = (fs: FileSystem.FileSystem, location: Paths, path: string) => {
	const fsPath = location.toFs(path);
	const unreachable = () =>
		Effect.map(Effect.isSuccess(fs.readLink(fsPath)), (isLink) =>
			isLink ? ("DeadLink" as const) : ("Missing" as const),
		);

	return fs.stat(fsPath).pipe(
		Effect.map(({ type }) => type),
		// A path below a file is `NotFound` on Windows and `BadResource` elsewhere.
		Effect.catchReasons("PlatformError", {
			NotFound: unreachable,
			BadResource: unreachable,
		}),
	);
};

const notFiles = new Set<string>(["Directory", "DeadLink", "Missing"]);

/**
 * Workspace files with edits on top. Edits stay in memory, and disk contents are read once, so
 * every step sees the same starting files. Paths are relative to the workspace root.
 */
export const makeOverlay = (
	fs: FileSystem.FileSystem,
	location: Paths,
	bindings: Bindings,
	snapshot: Snapshot,
) =>
	Effect.gen(function* () {
		const entries = new Map<string, Entry>();
		/** Paths on disk that an edit moved away. */
		const vacated = new Set<string>();
		const reads = new Map<string, string | null>();
		const globs: Array<StagedGlob> = [];
		const files = new Map<string, FileKeys>();
		/** The edited path that reaches each file. */
		const pathByKey = new Map<string, string>();

		/** Where writing to a path would end up. Missing parts keep their names. */
		const realPath = (
			path: string,
			rest = "",
		): Effect.Effect<string, PlatformError.PlatformError> =>
			Effect.gen(function* () {
				const fsPath = location.toFs(path);

				if (path === "" || (yield* fs.exists(fsPath)))
					return join(yield* fs.realPath(fsPath === "" ? "." : fsPath), rest);

				return yield* realPath(dirname(path), join(path.split("/").at(-1) ?? "", rest));
			});
		const root = paths({ root: yield* realPath("") });
		const bound = [...bindings.packages.values()];
		const manifests = new Set([
			...bound.map(({ files: { manifest } }) => manifest),
			...(snapshot.manifestFiles?.keys() ?? []),
		]);
		const manifestKeys = new Map<string, string>();

		for (const manifest of manifests) {
			const recorded = snapshot.manifestFiles?.get(manifest);

			for (const key of recorded ?? (yield* fileKeys(fs, location, manifest)))
				manifestKeys.set(key, manifest);
		}

		const versionDirectories = yield* Effect.forEach(bound, ({ files: { versions } }) =>
			Effect.map(realPath(versions), (real) => [versions, real] as const),
		);

		const disk = (path: string) =>
			Effect.gen(function* () {
				if (reads.has(path)) return reads.get(path) ?? null;

				const kind = yield* kindOf(fs, location, path);
				const text =
					kind === "Missing" || kind === "DeadLink"
						? null
						: yield* fs.readFileString(location.toFs(path));
				reads.set(path, text);

				return text;
			});

		const read = (path: string) =>
			Effect.suspend(() => {
				const entry = entries.get(path);

				if (entry !== undefined) return Effect.succeed(entry.content);

				return vacated.has(path) ? Effect.succeed(null) : disk(path);
			});

		const select = (patterns: ReadonlyArray<string>, excluded: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const exclude = [...excluded, ...skipped];
				const found = yield* globAll(fs, location, patterns, exclude);
				// `**` also matches directories, and a link can lead nowhere.
				const matched = yield* Effect.filter(found, (path) =>
					Effect.map(kindOf(fs, location, path), (kind) => !notFiles.has(kind)),
				);
				const except = found.filter((path) => !matched.includes(path));
				const staged = [...entries.keys()].filter((path) =>
					matchesGlob(path, patterns, exclude),
				);
				const selected = Arr.sort(
					[...new Set([...matched.filter((path) => !vacated.has(path)), ...staged])],
					Order.String,
				);
				globs.push({ pattern: patterns, exclude, except, matched, selected });

				return selected;
			});

		/** Refuses a path that steps must not write, and claims the file it reaches. */
		const claim = (step: StepTrace, path: string): Effect.Effect<void, Failure> =>
			Effect.gen(function* () {
				if (files.has(path)) return undefined;

				const real = yield* realPath(path);

				if (typeof root.fromRoot(real) !== "string") {
					return yield* refuse(
						step,
						"OutsideWorkspace",
						`${path} leads outside the workspace.`,
						[path],
					);
				}

				const keys = yield* fileKeys(fs, location, path);
				const manifest =
					[...manifests].find((candidate) => same(candidate, path)) ??
					keys.map((key) => manifestKeys.get(key)).find((found) => found !== undefined);

				if (manifest !== undefined) {
					return yield* refuse(
						step,
						"ProtectedPath",
						`${path} is a manifest that the release manages.`,
						[path, manifest],
					);
				}

				const versions = versionDirectories.find(
					([directory, realDirectory]) =>
						inside(directory, path) || inside(realDirectory, real),
				);

				if (versions !== undefined) {
					return yield* refuse(
						step,
						"ProtectedPath",
						`${path} is in ${versions[0]}, which holds generated versions.`,
						[path, versions[0]],
					);
				}

				const alias = keys
					.map((key) => pathByKey.get(key))
					.find((found) => found !== undefined);

				if (alias !== undefined) {
					return yield* refuse(
						step,
						"PathConflict",
						`${path} and ${alias} are the same file. Edit it by one path.`,
						[path, alias],
					);
				}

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

				for (const parent of ancestors(path)) {
					const kind = yield* kindOf(fs, location, parent);

					if (kind === "Missing") break;

					if (kind === "DeadLink")
						return yield* conflict(`is inside ${parent}, a link to nothing.`, parent);

					if (kind !== "Directory")
						return yield* conflict(`cannot be inside the file ${parent}.`, parent);
				}

				const kind = yield* kindOf(fs, location, path);

				if (kind === "DeadLink") return yield* conflict("is a link to nothing.");

				if (kind !== "Missing" && !vacated.has(path))
					return yield* conflict("already exists.");

				yield* disk(path);
				return yield* claim(step, path);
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
					// Decoding replaced bytes that are not UTF-8, so writing the text would lose them.
					if (from.content.includes("\uFFFD")) {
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
