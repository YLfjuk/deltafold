import { Effect, Equal, FileSystem, Predicate } from "effect";
import type { PlatformError } from "effect";

import { issue, PrepareError, StepFailed } from "../../foundation/error.ts";
import type { StepTrace } from "../../foundation/error.ts";
import type { ReleasePlan, ReleaseStep } from "../planning/index.ts";
import { rootOf } from "./bindings.ts";
import { dependencyRecords } from "./dependency-records.ts";
import type { FileKeys } from "./file-keys.ts";
import type { Prepared } from "./files.ts";
import { escapeGlob } from "./glob.ts";
import { makeOverlay, refuse } from "./overlay.ts";
import { join, paths } from "./paths.ts";
import type { Snapshot } from "./resolve.ts";
import { isSupportedSource, stampSince } from "./since-tags.ts";

/** @since @next */
export type StageOptions = {
	/** What `Workspace.resolve` read. It supplies the root and the package directories. */
	readonly snapshot: Snapshot;
};

/**
 * The net result of every step that touched a file. A rename has two different paths.
 *
 * @since @next
 */
export type StagedChange = {
	/** The file on disk, or `null` for a new file. */
	readonly before: ReleaseStep.File | null;
	readonly after: ReleaseStep.File;
	/** The steps that changed the file, in order. */
	readonly steps: ReadonlyArray<StepTrace>;
};

/** @since @next */
export type StagedGlob = Prepared["globs"][number] & {
	/** What the step received: `matched`, adjusted for files that earlier steps added or moved. */
	readonly selected: ReadonlyArray<string>;
};

/**
 * Something worth knowing that is not a problem. It never fails a release.
 *
 * @since @next
 */
export type Notice = {
	readonly severity: "info";
	readonly message: string;
	/** The step's patterns, or the path of the file. */
	readonly subjects: ReadonlyArray<string>;
} & (
	| {
			/** No file matched, or a replacement found nothing to replace. */
			readonly reason: "NoMatches" | "NoReplacements";
			readonly data: {
				readonly step: StepTrace;
				readonly filesInspected: number;
				readonly replacements: number;
			};
	  }
	| {
			/** `Replace.since` left mentions of `@since @next` as they were. */
			readonly reason: "SkippedTags";
			readonly data: { readonly step: StepTrace; readonly lines: ReadonlyArray<number> };
	  }
);

/**
 * What a group's steps would do. It holds the results of every callback, so nothing has to run
 * again to use them.
 *
 * @since @next
 */
export type Staged<R = unknown> = {
	readonly _tag: "StagedRelease";
	readonly plan: ReleasePlan.ReleasePlan;
	/** Sorted by the path after the change. */
	readonly changes: ReadonlyArray<StagedChange>;
	/**
	 * For each released package, what the steps set and the generated `dependencies`. The types
	 * do not prove that every required field is there.
	 */
	readonly metadata: ReadonlyMap<string, ReleaseStep.Metadata<R>>;
	readonly notices: ReadonlyArray<Notice>;
	/**
	 * The contents on disk of every file a step looked at, with any byte order mark. A missing
	 * file is `null`.
	 */
	readonly reads: ReadonlyMap<string, string | null>;
	readonly globs: ReadonlyArray<StagedGlob>;
	/**
	 * Which file each changed path reached. The first key is the real path. A new file has only
	 * that key: the place where it would be created.
	 */
	readonly files: ReadonlyMap<string, FileKeys>;
};

type Target = {
	/** Relative to the workspace root, which is `""`. */
	readonly dir: string;
	readonly release?: { readonly name: string; readonly version: string };
};

const startsAtPackage = (path: string) => /^\.\.?(?:[\\/]|$)/.test(path);

const callbackFailed = (step: StepTrace, message: string, cause?: unknown) =>
	new StepFailed({
		reason: "StepCallback",
		message: `${step.step} ${step.kind}: ${message}`,
		subjects: step.package === undefined ? [] : [step.package],
		step,
		...(cause === undefined ? {} : { cause }),
	});

/** Keeps a failure that already names its step, such as a bad path given to `files.read`. */
const callbackError = (step: StepTrace) => (cause: unknown) =>
	cause instanceof StepFailed
		? cause
		: callbackFailed(
				step,
				`the callback failed: ${cause instanceof Error ? cause.message : String(cause)}`,
				cause,
			);

const text = (step: StepTrace, name: string, value: unknown) =>
	Predicate.isString(value)
		? Effect.succeed(value)
		: callbackFailed(step, `${name} must be a string.`);

/**
 * Runs the steps of the plan's group in memory and returns their combined result. It writes
 * nothing, and a failed or interrupted run returns none of the edits.
 *
 * Steps see the files as earlier steps left them. They cannot change manifests that
 * resolution read or files in a package's versions directory. The snapshot must come from
 * `Workspace.resolve`.
 *
 * Callbacks are ordinary code. Staging does not stop them from writing files or reading a
 * clock, so keep them free of side effects for repeatable results.
 *
 * @example
 * ```ts
 * const { input, snapshot } = yield* Workspace.resolve(workspace, group, {
 * 	packages: [{ package: widgets, changes: [retries] }],
 * });
 * const plan = yield* Effect.fromResult(ReleasePlan.calculate(ReleaseDraft.make(group, input)));
 * const staged = yield* ReleaseFiles.stage(plan, { snapshot });
 * ```
 *
 * @since @next
 */
export const stage = <M extends object, D, R>(
	plan: ReleasePlan.ReleasePlan<M, D, R>,
	options: StageOptions,
): Effect.Effect<
	Staged<R>,
	PrepareError | StepFailed | PlatformError.PlatformError,
	FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const { snapshot } = options;
		const { bindings } = snapshot;

		if (bindings === undefined) {
			return yield* new PrepareError({
				issues: [
					issue(
						"MissingSource",
						"Steps need package directories. Pass the snapshot from Workspace.resolve.",
					),
				],
			});
		}

		const unregistered = plan.versions.flatMap(({ package: name }) =>
			bindings.packages.has(name) ? [] : name,
		);

		if (unregistered.length > 0) {
			return yield* new PrepareError({
				issues: [
					issue(
						"MissingSource",
						`The snapshot has no directory for ${unregistered.join(", ")}.`,
						unregistered,
					),
				],
			});
		}

		if (plan.replacements.length > 0) {
			return yield* new PrepareError({
				issues: [
					issue(
						"UnsupportedSteps",
						"ReleaseFiles.stage does not run replacements. Use Replace.content steps in their place.",
						plan.replacements.map(({ match }) => match),
					),
				],
			});
		}

		const location = paths(rootOf(bindings));
		const overlay = yield* makeOverlay(fs, location, {
			bindings,
			snapshot,
			planned: plan.dependents.flatMap(({ manifest }) => manifest ?? []),
		});
		const notices: Array<Notice> = [];
		const metadata = new Map(
			plan.versions.map(({ package: name, dependencies }) => [
				name,
				new Map<string, unknown>(
					dependencies.length === 0
						? []
						: [["dependencies", dependencyRecords(dependencies)]],
				),
			]),
		);
		const metadataOf = (name: string) => Object.fromEntries(metadata.get(name) ?? []);

		const pathFrom = (step: StepTrace, dir: string, given: string) => {
			const path = location.fromRoot(startsAtPackage(given) ? join(dir, given) : given);

			return typeof path === "string"
				? Effect.succeed(path)
				: refuse(step, path.reason, path.message, path.subjects);
		};
		const patternFrom = (step: StepTrace, dir: string, given: string) => {
			if (!startsAtPackage(given)) return pathFrom(step, dir, given);

			const directories = dir === "" ? [] : dir.split("/");
			const parts = join(given).split("/");
			const up = parts.filter((part) => part === "..").length;

			if (up > directories.length) return pathFrom(step, dir, given);

			// A directory name can contain glob syntax.
			const base = directories.slice(0, directories.length - up).map(escapeGlob);

			return Effect.succeed([...base, ...parts.slice(up)].join("/"));
		};
		const select = (
			step: StepTrace,
			dir: string,
			{
				files,
				exclude,
			}: { readonly files: ReadonlyArray<string>; readonly exclude: ReadonlyArray<string> },
		) =>
			Effect.gen(function* () {
				const patterns = yield* Effect.forEach(files, (file) =>
					patternFrom(step, dir, file),
				);
				const excluded = yield* Effect.forEach(exclude, (file) =>
					patternFrom(step, dir, file),
				);

				return yield* overlay.select(step, patterns, excluded);
			});

		const contextOf = (step: StepTrace, { dir, release }: Target) => {
			const releases = plan.versions.map(({ package: name, version }) => ({
				package: bindings.packages.get(name)?.package,
				version: version.id,
				changes: version.changes,
				metadata: metadataOf(name),
			}));

			return {
				plan,
				releases,
				files: {
					read: (path: string) =>
						Effect.flatMap(pathFrom(step, dir, path), (found) =>
							overlay.read(step, found),
						),
					glob: (
						files: string | ReadonlyArray<string>,
						{ exclude = [] }: { readonly exclude?: ReadonlyArray<string> } = {},
					) =>
						select(step, dir, {
							files: typeof files === "string" ? [files] : files,
							exclude,
						}),
				},
				...releases.find((entry) => entry.package?.name === release?.name),
			};
		};

		/** Returns a plain value as it is, and calls a function with the step's context. */
		const evaluate = (step: StepTrace, target: Target, value: unknown, extra: object = {}) =>
			Effect.gen(function* () {
				if (!Predicate.isFunction(value)) return value;

				const returned: unknown = yield* Effect.try({
					try: (): unknown => value({ ...contextOf(step, target), ...extra }),
					catch: callbackError(step),
				});

				if (Predicate.isPromiseLike(returned)) {
					// Nothing awaits it, so a rejection must not surface as unhandled.
					returned.then(undefined, () => undefined);

					return yield* callbackFailed(
						step,
						"the callback returned a Promise. Return an Effect.",
					);
				}

				if (!Effect.isEffect(returned)) return returned;

				// oxlint-disable-next-line typescript/no-unsafe-type-assertion, effecttsgo/any-unknown-in-error-context, effecttsgo/unsafe-effect-type-assertion -- step types accept only Effects without requirements
				const effect = returned as Effect.Effect<unknown, unknown>;

				// oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the callback chooses the error, and mapError replaces it
				return yield* Effect.mapError(effect, callbackError(step));
			});
		const evaluateText = (
			step: StepTrace,
			target: Target,
			name: string,
			value: unknown,
			extra?: object,
		) =>
			Effect.flatMap(evaluate(step, target, value, extra), (found) =>
				text(step, name, found),
			);

		/** Yields each selected file as the steps so far leave it. */
		const selectFiles = (
			step: StepTrace,
			{ dir }: Target,
			selection: {
				readonly files: ReadonlyArray<string>;
				readonly exclude: ReadonlyArray<string>;
			},
			accepts: (path: string) => boolean = () => true,
		) =>
			Effect.gen(function* () {
				const selected = (yield* select(step, dir, selection)).filter(accepts);

				if (selected.length === 0) {
					notices.push({
						severity: "info",
						reason: "NoMatches",
						message: `${step.step} ${step.kind}: no files matched ${selection.files.join(", ")}.`,
						subjects: selection.files,
						data: { step, filesInspected: 0, replacements: 0 },
					});
				}

				return selected;
			});
		const reportReplacements = (
			step: StepTrace,
			files: ReadonlyArray<string>,
			inspected: number,
			replacements: number,
			target: string,
		) => {
			if (inspected === 0 || replacements > 0) return;

			notices.push({
				severity: "info",
				reason: "NoReplacements",
				message: `${step.step} ${step.kind}: replaced no ${target} in ${inspected} files.`,
				subjects: files,
				data: { step, filesInspected: inspected, replacements },
			});
		};
		const contentOf = (step: StepTrace, path: string) =>
			Effect.map(overlay.read(step, path), (content) => content ?? "");

		const annotate = (step: StepTrace, name: string, values: object, override: boolean) =>
			Effect.gen(function* () {
				const fields = metadata.get(name);

				for (const [field, value] of Object.entries(values)) {
					if (value === undefined || fields === undefined) continue;

					const conflict = (message: string) =>
						refuse(step, "MetadataConflict", message, [name, field]);

					if (field === "dependencies") {
						return yield* conflict(
							"planning generates dependencies, so a step cannot set it.",
						);
					}

					if (fields.has(field) && !override && !Equal.equals(fields.get(field), value)) {
						return yield* conflict(
							`${name} already has a different ${field}. Pass override: true to replace it.`,
						);
					}

					fields.set(field, value);
				}

				return undefined;
			});

		const run = (
			steps: ReadonlyArray<ReleaseStep.Any>,
			at: string,
			target: Target,
		): Effect.Effect<void, StepFailed | PlatformError.PlatformError> =>
			Effect.forEach(
				steps,
				({ operation }, index) => {
					const where = `${at}[${index}]`;
					const step: StepTrace = {
						step: where,
						kind: operation.kind,
						...(target.release === undefined ? {} : { package: target.release.name }),
					};

					return runOperation(operation, step, target);
				},
				{ discard: true },
			);

		const runOperation = (
			operation: ReleaseStep.Any["operation"],
			step: StepTrace,
			target: Target,
		): Effect.Effect<void, StepFailed | PlatformError.PlatformError> =>
			Effect.gen(function* () {
				switch (operation.kind) {
					case "ReleaseStep.each":
					case "ReleaseStep.for": {
						for (const { package: name, version } of plan.versions) {
							if (
								operation.kind === "ReleaseStep.for" &&
								operation.package.name !== name
							)
								continue;

							const dir = yield* pathFrom(
								step,
								"",
								bindings.packages.get(name)?.dir ?? "",
							);
							yield* run(operation.steps, step.step, {
								dir,
								release: { name, version: version.id },
							});
						}

						break;
					}

					case "Annotate.metadata": {
						const values = yield* evaluate(step, target, operation.metadata);

						if (!Predicate.isObject(values))
							return yield* callbackFailed(step, "metadata must be an object.");

						const names =
							target.release === undefined ? metadata.keys() : [target.release.name];

						for (const name of names)
							yield* annotate(step, name, values, operation.override);

						break;
					}

					case "File.create": {
						const given = yield* evaluateText(step, target, "path", operation.path);
						const path = yield* pathFrom(step, target.dir, given);
						const content = yield* evaluateText(
							step,
							target,
							"content",
							operation.content,
						);

						yield* overlay.create(step, path, content);

						break;
					}

					case "File.transform": {
						for (const path of yield* selectFiles(step, target, operation.selection)) {
							const file = { path, content: yield* contentOf(step, path) };
							const result = yield* evaluate(step, target, operation.transform, file);

							if (result === undefined) continue;

							const next = Predicate.isString(result) ? { content: result } : result;

							if (!Predicate.isObject(next)) {
								return yield* callbackFailed(
									step,
									"transform must return a string, an object, or undefined.",
								);
							}

							yield* overlay.update(step, file, {
								path:
									next.path === undefined
										? path
										: yield* pathFrom(
												step,
												target.dir,
												yield* text(step, "path", next.path),
											),
								content: yield* text(
									step,
									"content",
									next.content === undefined ? file.content : next.content,
								),
							});
						}

						break;
					}

					case "File.rename": {
						for (const path of yield* selectFiles(step, target, operation.selection)) {
							const file = { path, content: yield* contentOf(step, path) };
							const given = yield* evaluateText(
								step,
								target,
								"to",
								operation.to,
								file,
							);
							yield* overlay.update(step, file, {
								path: yield* pathFrom(step, target.dir, given),
								content: file.content,
							});
						}

						break;
					}

					case "Replace.content": {
						const { match, selection } = operation;
						const selected = yield* selectFiles(step, target, selection);
						let replacements = 0;

						for (const path of selected) {
							const file = { path, content: yield* contentOf(step, path) };
							const parts = file.content.split(match);

							if (parts.length === 1) continue;

							const replacement = yield* evaluateText(
								step,
								target,
								"with",
								operation.with,
								file,
							);
							replacements += parts.length - 1;
							yield* overlay.update(step, file, {
								path,
								content: parts.join(replacement),
							});
						}

						reportReplacements(
							step,
							selection.files,
							selected.length,
							replacements,
							`"${match}"`,
						);

						break;
					}

					case "Replace.since": {
						const { selection } = operation;
						const version = target.release?.version;

						if (version === undefined) {
							return yield* refuse(step, "InvalidStep", "it needs a package.", []);
						}

						const selected = yield* selectFiles(
							step,
							target,
							selection,
							isSupportedSource,
						);
						let replacements = 0;

						for (const path of selected) {
							const file = { path, content: yield* contentOf(step, path) };
							const stamped = stampSince(path, file.content, version);
							replacements += stamped.count;
							yield* overlay.update(step, file, { path, content: stamped.text });

							if (stamped.skipped.length === 0) continue;

							notices.push({
								severity: "info",
								reason: "SkippedTags",
								message: `${step.step} ${step.kind}: ${path} mentions "@since @next" outside a clear doc comment tag, on line ${stamped.skipped.join(", ")}.`,
								subjects: [path],
								data: { step, lines: stamped.skipped },
							});
						}

						reportReplacements(
							step,
							selection.files,
							selected.length,
							replacements,
							"eligible @since @next tags",
						);
					}
				}

				return undefined;
			});

		yield* run(plan.steps, "steps", { dir: "" });

		return {
			_tag: "StagedRelease",
			plan,
			changes: overlay.changes(),
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the group's types check what each step adds
			metadata: new Map(
				[...metadata.keys()].map((name) => [name, metadataOf(name)]),
			) as ReadonlyMap<string, unknown> as ReadonlyMap<string, ReleaseStep.Metadata<R>>,
			notices,
			reads: overlay.reads,
			globs: overlay.globs,
			files: overlay.files,
		} satisfies Staged<R>;
	}).pipe(Effect.withSpan("ReleaseFiles.stage"));
