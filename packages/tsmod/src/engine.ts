import type { Result, Scope } from "effect";
import { Array as Arr, Cause, Context, Effect, Option, Order, Schema } from "effect";
import type { SourceFile } from "typescript/ast";
import type { Project as CompilerProject } from "typescript/async";

import { TypeScript } from "@deltafold/typescript";
import type { Action } from "deltafold";
import { Handler } from "deltafold";
import type { Edits, FileEdit } from "./edits.ts";
import { applyEdits, makeEdits, splitByteOrderMark } from "./edits.ts";
import type { AdapterCause, Failure, GuardedError } from "./errors.ts";
import {
	CompilerFailed,
	EditRejected,
	ReadFailed,
	SyntaxErrors,
	TransformFailed,
	WriteFailed,
} from "./errors.ts";
import { checkJson, isJsonPath } from "./jsonc.ts";
import type { Info } from "./project.ts";

// oxlint-disable-next-line typescript/no-generated-empty-object-type -- Transforms without services declare an empty service map.
export type NoServices = Record<never, never>;

export type ServiceIds<S extends Handler.ServiceMap> = {
	[K in keyof S]: S[K] extends Context.Key<infer I, any> ? I : never;
}[keyof S];

export type ResolvedServices<S extends Handler.ServiceMap> = {
	readonly [K in keyof S]: S[K]["Service"];
};

/** The files of one compiler project that the action matched. */
export type Unit = {
	readonly info: Info;
	readonly project: CompilerProject;
	/** Root-relative paths, sorted. */
	readonly files: ReadonlyArray<string>;
	/** Source files of `files` that have no syntax errors. */
	readonly sources: ReadonlyMap<string, SourceFile>;
	readonly blocked: boolean;
	/** The root-relative path of a matched file, from any name the compiler uses for it. */
	readonly pathOf: (fileName: string) => string | undefined;
	readonly compilerPath: (path: string) => string;
	/** Accepts nodes of `allowed` files only. */
	readonly edits: (allowed: ReadonlyArray<string>) => Edits;
};

export type UnitResult<C> = {
	readonly failures: ReadonlyArray<Failure<C>>;
	readonly edits: ReadonlyArray<FileEdit>;
};

type Pending = { readonly writes: ReadonlyArray<TypeScript.Write> };

const readFailed =
	(actionId: string) =>
	({ root, path, reason, cause }: TypeScript.ReadFailed) =>
		new ReadFailed({ actionId, root, path, reason, cause });

const request = <T>(actionId: string, root: string, evaluate: () => PromiseLike<T>) =>
	Effect.tryPromise({
		try: () => Promise.resolve(evaluate()),
		catch: (cause) => new CompilerFailed({ actionId, root, stage: "request", cause }),
	});

export const projectInfo = (
	workspace: Pick<TypeScript.Workspace, "root" | "canonical">,
	project: { readonly id: unknown; readonly configFileName: string | undefined },
): Info => {
	const config = project.configFileName;

	if (config === undefined) return { kind: "inferred", id: String(project.id) };

	const absolute = config.replaceAll("\\", "/");
	const prefix = workspace.canonical(workspace.root).replace(/\/?$/, "/");

	return {
		kind: "configured",
		config: workspace.canonical(absolute).startsWith(prefix)
			? absolute.slice(prefix.length)
			: absolute,
	};
};

const infoKey = (info: Info) => (info.kind === "configured" ? info.config : `inferred:${info.id}`);

const byKey = Order.mapInput(Order.String, ([key]: readonly [string, unknown]) => key);

const byPathAndProject = Order.combine(
	Order.mapInput(Order.String, (failure: Failure<unknown>) => failure.path ?? ""),
	Order.mapInput(Order.String, (failure: Failure<unknown>) => infoKey(failure.project)),
);

const loadUnits = (
	actionId: string,
	workspace: TypeScript.Workspace,
	{ snapshot, compilerPath }: TypeScript.Opened,
	paths: ReadonlyArray<string>,
	raws: ReadonlyMap<string, string>,
) =>
	Effect.gen(function* () {
		const { root } = workspace;
		const byCanonical = new Map<string, string>();

		for (const path of paths) {
			for (const name of [workspace.absolute(path), compilerPath(path)]) {
				const key = workspace.canonical(name);
				const owner = byCanonical.get(key);

				// Two matched files must never share a compiler name.
				if (owner !== undefined && owner !== path) {
					return yield* new CompilerFailed({
						actionId,
						root,
						stage: "snapshot",
						cause: new Error(`${path} and ${owner} share the compiler name ${name}`),
					});
				}

				byCanonical.set(key, path);
			}
		}

		const pathOf = (fileName: string) => byCanonical.get(workspace.canonical(fileName));
		const groups = new Map<string, { project: CompilerProject; files: Array<string> }>();

		for (const path of paths) {
			const project = yield* request(actionId, root, () =>
				snapshot.getDefaultProjectForFile(compilerPath(path)),
			);

			if (project === undefined) {
				return yield* new CompilerFailed({
					actionId,
					root,
					stage: "request",
					cause: new Error(`The compiler assigned no project to ${path}`),
				});
			}

			const key = String(project.id);
			const group = groups.get(key) ?? { project, files: [] };
			group.files.push(path);
			groups.set(key, group);
		}

		const units: Array<Unit> = [];
		const failures: Array<Failure<SyntaxErrors>> = [];

		for (const { project, files } of groups.values()) {
			const info = projectInfo(workspace, project);
			const sources = new Map<string, SourceFile>();
			let blocked = false;

			for (const path of files) {
				const sourceFile = yield* request(actionId, root, () =>
					project.program.getSourceFile(compilerPath(path)),
				);

				if (
					sourceFile === undefined ||
					sourceFile.text !== splitByteOrderMark(raws.get(path) ?? "").text
				) {
					return yield* new ReadFailed({ actionId, root, path, reason: "changed" });
				}

				const diagnostics = yield* request(actionId, root, () =>
					project.program.getSyntacticDiagnostics(compilerPath(path)),
				);

				if (diagnostics.length > 0) {
					blocked = true;
					failures.push({
						project: info,
						path,
						cause: new SyntaxErrors({
							path,
							messages: diagnostics.map((diagnostic) => diagnostic.text),
						}),
					});
				} else sources.set(path, sourceFile);
			}

			const edits = (allowed: ReadonlyArray<string>) => {
				const permitted = new Set(allowed);

				return makeEdits((sourceFile) => {
					const fileName = String(sourceFile.fileName);
					const path = pathOf(fileName);

					if (path === undefined || !permitted.has(path)) {
						throw new EditRejected({
							path: path ?? fileName,
							reason: "The transform may not edit this file",
							ranges: [],
						});
					}

					return path;
				});
			};

			units.push({
				info,
				project,
				files,
				sources,
				blocked,
				pathOf,
				compilerPath,
				edits,
			});
		}

		return { units, failures };
	});

/**
 * The snapshot closes when the phase ends. The locks stay until the occurrence ends.
 */
export const prepare = <C, R>(
	action: Action.Any,
	include: ReadonlyArray<string>,
	run: (unit: Unit) => Effect.Effect<UnitResult<C | AdapterCause>, CompilerFailed, R>,
): Effect.Effect<
	Handler.Preparation<Pending>,
	TransformFailed<C> | ReadFailed | CompilerFailed,
	TypeScript.Workspace | Scope.Scope | R
> =>
	Effect.gen(function* () {
		const workspace = yield* TypeScript.Workspace;
		const { root } = workspace;

		const paths = yield* workspace.match(include).pipe(Effect.mapError(readFailed(action.id)));

		if (paths.length === 0) return Handler.skip("No files match the include patterns");

		yield* workspace.lock(paths);
		const raws = new Map<string, string>();
		const texts: Array<TypeScript.OpenFile> = [];

		for (const path of paths) {
			const raw = yield* workspace.read(path).pipe(Effect.mapError(readFailed(action.id)));
			raws.set(path, raw);
			texts.push({ path, text: splitByteOrderMark(raw).text });
		}

		const { failures, edits, projects } = yield* Effect.scoped(
			Effect.gen(function* () {
				const opened = yield* workspace.open(texts).pipe(
					Effect.mapError(
						({ cause }) =>
							new CompilerFailed({
								actionId: action.id,
								root,
								stage: "snapshot",
								cause,
							}),
					),
				);
				const loaded = yield* loadUnits(action.id, workspace, opened, paths, raws);
				const collected: Array<Failure<C | AdapterCause>> = [...loaded.failures];
				const produced: Array<FileEdit> = [];
				const owners = new Map<string, Info>();

				for (const unit of loaded.units) {
					for (const path of unit.files) owners.set(path, unit.info);

					const result = yield* run(unit);
					collected.push(...result.failures);
					produced.push(...result.edits);
				}

				return { failures: collected, edits: produced, projects: owners };
			}),
		);

		if (failures.length > 0) {
			return yield* new TransformFailed<C>({
				actionId: action.id,
				root,
				failures: Arr.sort(failures, byPathAndProject),
			});
		}

		const byPath = new Map<string, Array<FileEdit>>();

		for (const edit of edits) {
			const list = byPath.get(edit.path) ?? [];
			list.push(edit);
			byPath.set(edit.path, list);
		}

		const writes: Array<TypeScript.Write> = [];
		const rejected: Array<Failure<EditRejected>> = [];

		for (const [path, fileEdits] of Arr.sort(byPath, byKey)) {
			const raw = raws.get(path);
			const project = projects.get(path);

			// Earlier checks reject edits for files that were not matched.
			if (raw === undefined || project === undefined) {
				return yield* Effect.die(new Error(`${path} is not a matched file`));
			}

			const { bom, text } = splitByteOrderMark(raw);
			const applied = applyEdits(path, text, fileEdits);

			if (applied instanceof EditRejected) {
				rejected.push({ project, path, cause: applied });
				continue;
			}

			const reason = isJsonPath(path) ? checkJson(text, applied) : undefined;

			if (reason !== undefined) {
				rejected.push({
					project,
					path,
					cause: new EditRejected({ path, reason, ranges: [] }),
				});
				continue;
			}

			const next = bom + applied;

			if (next !== raw) writes.push({ path, expected: raw, text: next });
		}

		if (rejected.length > 0) {
			return yield* new TransformFailed<C>({ actionId: action.id, root, failures: rejected });
		}

		if (writes.length === 0) return Handler.skip("No matched file would change");

		return Handler.prepared<Pending>({ writes });
	}).pipe(Effect.withSpan("TSMod.prepare"));

export const apply = Effect.fn("TSMod.apply")(function* (
	actionId: string,
	pending: Pending,
): Effect.fn.Return<void, WriteFailed, TypeScript.Workspace> {
	const workspace = yield* TypeScript.Workspace;
	yield* workspace
		.write(pending.writes)
		.pipe(
			Effect.mapError(
				({ root, writtenPaths, failed, pendingPaths }) =>
					new WriteFailed({ actionId, root, writtenPaths, failed, pendingPaths }),
			),
		);
});

/** Wraps a cause that no guard recognized, as `Handler.promise` does. */
export const unexpected = (action: Action.Any, cause: unknown) =>
	new Handler.UnexpectedHandlerError({
		actionId: action.id,
		kind: action.kind,
		phase: "prepare",
		cause,
	});

/** Keeps `EditRejected` and recognized errors; wraps the rest with `unexpected`. */
export const classify =
	<G extends ReadonlyArray<Handler.ErrorGuard>>(action: Action.Any, guards: G) =>
	(cause: unknown): GuardedError<G[number]> | Handler.UnexpectedHandlerError | EditRejected => {
		if (cause instanceof EditRejected) return cause;

		const declared = guards.some((guard) =>
			Schema.isSchema(guard) ? Schema.is(guard)(cause) : guard(cause),
		);

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A guard recognized the cause.
		return declared ? (cause as GuardedError<G[number]>) : unexpected(action, cause);
	};

export const resolveServices = <S extends Handler.ServiceMap>(services: S | undefined) =>
	Effect.map(
		Effect.context<ServiceIds<S>>(),
		(context) =>
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries does not track keys.
			Object.fromEntries(
				Reflect.ownKeys(services ?? {}).flatMap((name) => {
					const key = services?.[name];

					return key === undefined ? [] : [[name, Context.get(context, key)]];
				}),
			) as ResolvedServices<S>,
	);

/**
 * Interruption aborts the transform's signal and stays interruption.
 */
export const runPromise = <T, C>(
	call: (signal: AbortSignal) => PromiseLike<T> | T,
	classifyCause: (cause: unknown) => C,
): Effect.Effect<Result.Result<T, C>> =>
	Effect.result(
		Effect.tryPromise({
			// Declaring `signal` makes Effect.tryPromise allocate an AbortController.
			try: (signal) => Promise.resolve(call(signal)),
			catch: classifyCause,
		}),
	);

/**
 * Wraps a defect with `unexpected`, except an `EditRejected` thrown by an edit helper.
 */
export const runEffect = <T, E, R>(
	action: Action.Any,
	transform: Effect.Effect<T, E, R>,
): Effect.Effect<Result.Result<T, E | Handler.UnexpectedHandlerError | EditRejected>, never, R> =>
	Effect.result(
		Effect.catchCause(
			transform,
			(cause): Effect.Effect<never, E | Handler.UnexpectedHandlerError | EditRejected> => {
				if (Cause.hasInterrupts(cause)) return Effect.failCause(Cause.interrupt());

				const failure = Cause.findErrorOption(cause);

				if (Option.isSome(failure)) return Effect.fail(failure.value);

				const defect = Cause.squash(cause);

				return Effect.fail(
					defect instanceof EditRejected ? defect : unexpected(action, defect),
				);
			},
		),
	);
