import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, FileSystem, Layer, Path, Scope } from "effect";
import type { Snapshot } from "typescript/async";

import { Compiler, CompilerUnavailable } from "../compiler.ts";
import * as Workspace from "../workspace.ts";
import { request } from "./request.ts";
import { start as startTransport } from "./transport.ts";
import { unretainedConfigs } from "./unretained-configs.ts";

const jsoncSuffix = ".deltafold.json";

const openSnapshot = (create: () => Promise<Snapshot>) =>
	Effect.acquireRelease(request(create), (snapshot) =>
		Effect.ignore(request(() => snapshot.dispose())),
	);

/**
 * TypeScript 7.1 finds no project for a `.jsonc` file. Each snapshot therefore
 * opens such a file under a hidden `.json` name beside it and serves its text from
 * memory, so nothing is written under that name. Each snapshot picks a name that is free
 * on disk and differs, ignoring case, from every opened file.
 */
const compiler = (cwd: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const scope = yield* Effect.scope;
		// The first snapshot loads the API and starts the process, which the layer's scope
		// stops. A failed start stays cached, so nothing starts the compiler again.
		const cachedStart = yield* Effect.cached(
			Effect.acquireRelease(
				request(async () => {
					const { API } = await import("typescript/async");

					return new API({ transport: await startTransport(cwd) });
				}),
				(api) => Effect.ignore(request(() => api.close())),
			).pipe(Scope.provide(scope)),
		);
		// The cache forgets a start whose last caller is interrupted, but the process still
		// starts. Callers therefore wait for it, so the next one reuses it.
		const start = Effect.uninterruptible(cachedStart);

		const allocate = (path: string, taken: Set<string>) =>
			Effect.gen(function* () {
				const slash = path.lastIndexOf("/");

				for (let attempt = 0; attempt < 16; attempt++) {
					const token = Math.random().toString(36).slice(2, 10);
					const candidate = `${path.slice(0, slash)}/.${path.slice(slash + 1)}.${token}${jsoncSuffix}`;

					if (taken.has(candidate.toLowerCase())) continue;

					// A name whose existence cannot be checked counts as taken.
					if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => true)))
						continue;

					taken.add(candidate.toLowerCase());

					return candidate;
				}

				return yield* new CompilerUnavailable({
					cause: new Error(`Could not choose a compiler name for ${path}`),
				});
			});

		return Compiler.of({
			open: (files) =>
				Effect.gen(function* () {
					const taken = new Set(files.map((file) => file.path.toLowerCase()));
					const aliases = new Map<string, string>();

					for (const file of files) {
						if (/\.jsonc$/i.test(file.path))
							aliases.set(file.path, yield* allocate(file.path, taken));
					}

					const compilerPath = (path: string) => aliases.get(path) ?? path;
					const layered = Object.fromEntries(
						files.flatMap((file) => {
							const alias = aliases.get(file.path);

							return alias === undefined ? [] : [[alias, file.text]];
						}),
					);

					const api = yield* start;
					const openFiles = files.map((file) => compilerPath(file.path));
					const openProjects = yield* unretainedConfigs(api, openFiles).pipe(
						Effect.provideService(FileSystem.FileSystem, fs),
					);
					const fileSystem =
						aliases.size === 0
							? {}
							: { fileSystem: { kind: "layer", files: layered } as const };

					if (openProjects.length === 0) {
						const snapshot = yield* openSnapshot(() =>
							api.createSnapshot({ openFiles, ...fileSystem }),
						);

						return { snapshot, compilerPath };
					}

					const openScope = yield* Effect.scope;
					const snapshot = yield* openSnapshot(() =>
						api.createSnapshot({ openProjects, ...fileSystem }),
					).pipe(
						Effect.flatMap((first) =>
							openSnapshot(() => first.update({ openFiles })).pipe(
								Scope.provide(openScope),
							),
						),
						Effect.scoped,
					);

					return { snapshot, compilerPath };
				}),
		});
	});

/**
 * Provides `TypeScript.Workspace` with Node's file system and the TypeScript compiler.
 * The compiler process starts when the first snapshot opens and stops when the layer's
 * scope closes. A relative `root` resolves against the current working directory.
 *
 * @example
 * ```ts
 * const files = Effect.gen(function* () {
 * 	const workspace = yield* TypeScript.Workspace;
 *
 * 	return yield* workspace.match(["src/*.ts"]);
 * }).pipe(Effect.provide(TypeScriptNode.layer({ root: process.cwd() })));
 * ```
 *
 * @since @next
 */
export const layer = (options: { readonly root: string }): Layer.Layer<Workspace.Workspace> =>
	Workspace.layer(options).pipe(
		Layer.provide(
			Layer.effect(
				Compiler,
				Effect.flatMap(Path.Path, (path) => compiler(path.resolve(options.root))),
			),
		),
		Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
	);
