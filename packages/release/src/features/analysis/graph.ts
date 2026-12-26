import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node, SourceFile } from "typescript/ast";
import { isPropertyAccessExpression, isStringLiteralLikeNode, SyntaxKind } from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Target } from "./evidence.ts";
import { loadsOf } from "./loads.ts";
import { isAliasLike } from "./module-map.ts";
import type { Reader } from "./reader.ts";
import { ask } from "./reader.ts";
import { makeRuntimeFiles } from "./runtime-files.ts";
import {
	isAmbient,
	isDeclarationFile,
	isErasedImport,
	isRelative,
	isTypeOnlyAlias,
	typeKinds,
} from "./syntax.ts";

const concurrency = 8;

const withoutExtension = (path: string) =>
	path.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

const keyOf = (workspace: TypeScript.Workspace, path: string) =>
	withoutExtension(workspace.canonical(workspace.absolute(path)));

/** Whether an unresolved specifier could be an alias. Without a config, any name could be. */
const couldBeAlias = (project: Project, specifier: string) =>
	isAliasLike(project, specifier) ||
	(project.configFileName === undefined && !specifier.startsWith("node:"));

type Specifier = {
	readonly text: string;
	/** Absolute. Absent when the compiler did not resolve the specifier. */
	readonly paths: ReadonlyArray<string> | undefined;
	/** Whether it only imports types, so it loads nothing. */
	readonly isErased: boolean;
};

/** What a module loads when it runs, with root-relative paths. */
type Loaded = {
	readonly files: ReadonlyArray<string>;
	/** The removable files that a loader in it could load. */
	readonly removable: ReadonlyArray<string>;
	/** A specifier whose file analysis cannot find. */
	readonly unknown: string | undefined;
};

/** Why a module could stop working after a release. */
type Broken =
	| { readonly kind: "removable"; readonly path: string; readonly from: string }
	| { readonly kind: "unknown"; readonly specifier: string; readonly from: string };

/** What one module says about the modules it loads and the loaders it can hold. */
type Scanned = {
	readonly project: Project;
	readonly file: SourceFile;
	/** Root-relative. */
	readonly from: string;
	readonly loads: ReturnType<typeof loadsOf>;
	/** The specifiers that load relative to this file, with the files they resolve to. */
	readonly specifiers: ReadonlyArray<Specifier>;
	/** The workspace modules it loads. */
	readonly edges: ReadonlyArray<string>;
	/** Whether it creates a loader or passes one on. */
	readonly holdsLoader: boolean;
	/** Whether a file that no project includes could give it a loader. */
	readonly isSupplied: boolean;
	/** Whether it uses code that analysis does not read, which could be a loader. */
	readonly isOpaque: boolean;
};

/** The scanned modules of one project, by canonical path. */
type Scan = {
	readonly scanned: ReadonlyMap<string, Scanned>;
	/** The modules on both sides of each edge. */
	readonly links: ReadonlyMap<string, ReadonlySet<string>>;
};

/** Whether text mentions a loader in any other way than to call `require` directly. */
const loaderPattern = /createRequire|\brequire\b(?!\s*\(\s*["'`])/;
const codePattern = /\.[cm]?[jt]sx?$/;

// Declarations of the language and of Node, whose only loaders `loadsOf` finds by name.
const platformPattern = /\/node_modules\/@types\/node\/|\/lib\.[^/]*\.d\.ts$/;

/** Every module that these modules reach. */
const reachFrom = (start: string, edges: (path: string) => Iterable<string>) => {
	const reached = new Set([start]);

	for (const path of reached) for (const next of edges(path)) reached.add(next);

	return [...reached];
};

/**
 * The files that declare the functions a module calls, such as a global loader. `isUnknown`
 * means that a `declare` in the module itself describes one of them.
 */
const calleesOf = ({ file, loads, project }: Scanned) =>
	Effect.gen(function* () {
		const names = [...loads.required, ...loads.others].map(({ callee }) =>
			isPropertyAccessExpression(callee) ? callee.name : callee,
		);
		const symbols =
			names.length === 0 ? [] : yield* ask(() => project.checker.getSymbolAtLocation(names));
		const paths: Array<string> = [];
		let isUnknown = false;

		for (const handle of symbols.flatMap((symbol) => symbol?.declarations ?? [])) {
			if (handle.path !== file.path) paths.push(handle.path);
			else if (!isUnknown) {
				const node = yield* ask(() => handle.resolve(project));
				isUnknown = node !== undefined && isAmbient(node);
			}
		}

		return { paths, isUnknown };
	});

/** Whether a specifier must lead to a workspace file. */
const isWorkspaceLoad = (reader: Reader, project: Project, { paths, text }: Specifier) =>
	paths === undefined
		? isRelative(text) || isAliasLike(project, text)
		: paths.some((path) => reader.pathOf(path) !== undefined);

/** The text between each two quotes, which includes every specifier. */
const quoted = (text: string) =>
	Array.from(text.matchAll(/(?=["'`]([^"'`\s]+)["'`])/g), ([, found = ""]) => found);

/**
 * Finds what the workspace modules of these projects load. `removable` lists the pending
 * files and drafts. A specifier that could name one of them counts as a load of it.
 *
 * The compiler does not resolve every specifier: it skips `require` in TypeScript files, it
 * can stop at declarations, and a file that no config includes has no `paths`. A loader can
 * also arrive under any name from another module. Analysis does not follow that value: it
 * asks whether any module that the file is connected to could have supplied one.
 */
export const makeGraph = (
	workspace: TypeScript.Workspace,
	reader: Reader,
	projects: ReadonlyArray<Project>,
	removable: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const runtime = yield* makeRuntimeFiles(workspace, removable);
		const keys = removable.map((path) => ({ path, key: keyOf(workspace, path) }));
		const pathsOf = (matches: (key: string) => boolean) =>
			keys.flatMap(({ key, path }) => (matches(key) ? path : []));
		const idOf = (path: string) => workspace.canonical(workspace.absolute(path));

		/** Follows the manifest of each package around the files, under all conditions. */
		const mapped = (specifier: string) => {
			const targets = new Set(
				runtime.mapped(specifier).map((target) => keyOf(workspace, target)),
			);

			return pathsOf((key) => targets.has(key));
		};

		/** Matches by the last segment, for a path from an unknown directory. */
		const similar = (specifier: string) => {
			const path = withoutExtension(specifier.replaceAll("\\", "/").replace(/\/$/, ""));
			const [, segment] = /\/([^/]+)$/.exec(path) ?? [];

			if (/(?:^|\/)\.{1,2}$/.test(path))
				return removable.filter((file) => /\/index\.[^/]+$/.test(file));

			return segment === undefined
				? []
				: pathsOf((key) => key.endsWith(`/${workspace.canonical(segment)}`));
		};

		/** The removable files that a specifier names from this module or through a package. */
		const named = (from: string, specifier: string) => {
			if (!isRelative(specifier)) return mapped(specifier);

			const target = keyOf(
				workspace,
				ReleaseSource.join(ReleaseSource.dirname(from), specifier),
			);

			return pathsOf((key) => key === target);
		};

		/** The removable files that a specifier could name when the compiler did not resolve it. */
		const candidates = (project: Project, from: string, specifier: string) => {
			if (isRelative(specifier)) return named(from, specifier);

			return couldBeAlias(project, specifier)
				? removable
				: [...similar(specifier), ...mapped(specifier)];
		};

		/** Follows files that no project includes. Without a file, anything could load. */
		const readOutside = (start: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const paths = new Set(start);
				let passesLoader = start.length === 0;

				for (const path of paths) {
					const text = codePattern.test(path) ? yield* runtime.textOf(path) : undefined;

					if (text === undefined) continue;

					passesLoader ||= loaderPattern.test(text);

					for (const name of quoted(text))
						for (const next of yield* runtime.filesOf(path, name, [])) paths.add(next);
				}

				return { paths: [...paths], passesLoader };
			});

		const scan = (
			project: Project,
			fileName: string,
			sources: ReadonlyMap<string, ReadonlyArray<string>>,
		) =>
			Effect.gen(function* () {
				const file = yield* ask(() => project.program.getSourceFile(fileName));
				const from = reader.pathOf(fileName);

				if (file === undefined || from === undefined) return undefined;

				const { checker, program } = project;
				/** Whether the file itself gives the name a value, and not only a type. */
				const isLocal = (name: Identifier) =>
					Effect.gen(function* () {
						const symbol = yield* reader.symbolAt({ path: from, file, project }, name);

						for (const handle of symbol?.declarations ?? []) {
							if (
								handle.path !== file.path ||
								handle.kind === SyntaxKind.SourceFile ||
								handle.kind === SyntaxKind.ExportSpecifier ||
								typeKinds.has(handle.kind)
							)
								continue;

							const node = yield* ask(() => handle.resolve(project));

							if (node !== undefined && !isAmbient(node) && !isTypeOnlyAlias(node))
								return true;
						}

						return false;
					});
				const loads = loadsOf(file);
				const nodes = [...file.imports.filter(isStringLiteralLikeNode), ...loads.dynamic];
				let holdsLoader = loads.creates;
				let isSupplied = false;
				let isOpaque = isDeclarationFile(fileName);

				for (const { callee, specifier } of loads.required)
					if (!(yield* isLocal(callee))) nodes.push(specifier);

				for (const name of loads.passed) holdsLoader ||= !(yield* isLocal(name));

				const symbols =
					nodes.length === 0 ? [] : yield* ask(() => checker.getSymbolAtLocation(nodes));
				const specifiers: Array<Specifier> = [];
				const edges: Array<string> = [];

				for (const [index, node] of nodes.entries()) {
					const { text } = node;
					const paths =
						symbols[index]?.declarations.map((handle) => handle.path) ??
						(yield* ask(() =>
							program.getResolvedModuleFromModuleSpecifier(node, fileName),
						).pipe(Effect.map((module) => module && [module.resolvedFileName])));
					specifiers.push({ text, paths, isErased: isErasedImport(node) });

					for (const path of paths ?? []) {
						if (reader.pathOf(path) !== undefined) edges.push(path);
						else if (!platformPattern.test(path)) isOpaque = true;
					}

					if (paths !== undefined || text.startsWith("node:")) continue;

					if (!isRelative(text)) {
						isOpaque = true;
						continue;
					}

					// The compiler does not load what a TypeScript file requires.
					const path = ReleaseSource.join(ReleaseSource.dirname(from), text);
					const modules = sources.get(keyOf(workspace, path));

					if (modules === undefined) {
						const outside = yield* readOutside(yield* runtime.filesOf(from, text, []));
						isSupplied ||= outside.passesLoader;
						edges.push(...outside.paths.map(workspace.absolute));
					} else edges.push(...modules);
				}

				return {
					project,
					file,
					from,
					loads,
					specifiers,
					edges: edges.map((path) => workspace.canonical(path)),
					holdsLoader,
					isSupplied,
					isOpaque,
				} satisfies Scanned;
			});

		const scans = new Map<Project, Scan>();

		for (const project of removable.length === 0 ? [] : projects) {
			const names = yield* ask(() => project.program.getSourceFileNames());
			const local = names.filter((name) => reader.pathOf(name) !== undefined);
			const sources = new Map<string, Array<string>>();

			for (const name of local) {
				const key = keyOf(workspace, name);
				sources.set(key, [...(sources.get(key) ?? []), name]);
			}

			const scanned = new Map<string, Scanned>();

			for (const found of yield* Effect.forEach(
				local,
				(name) => scan(project, name, sources),
				{ concurrency },
			)) {
				if (found !== undefined) scanned.set(idOf(found.from), found);
			}

			const links = new Map<string, Set<string>>();

			for (const [path, { edges }] of scanned) {
				for (const edge of edges) {
					links.set(path, (links.get(path) ?? new Set()).add(edge));
					links.set(edge, (links.get(edge) ?? new Set()).add(path));
				}
			}

			scans.set(project, { links, scanned });
		}

		/** The removable files that a loader could load for a module. */
		const loadable = ({ links, scanned }: Scan, module: Scanned) =>
			Effect.gen(function* () {
				const { from, loads, project } = module;
				const calls = [...loads.required, ...loads.others].map(
					({ specifier }) => specifier.text,
				);
				const listed = new Set<Node>(module.file.imports);
				const strings = loads.strings.flatMap((node) =>
					listed.has(node) ? [] : node.text,
				);
				const exact = calls.flatMap((text) => named(from, text));
				const loose = [
					...calls.flatMap((text) => [
						...candidates(project, from, text),
						...similar(text),
					]),
					...strings.flatMap((text) => [...named(from, text), ...similar(text)]),
					// Here a loader can get its specifier from any constant of the file.
					...(module.holdsLoader
						? strings.flatMap((text) =>
								/^\S+$/.test(text) ? candidates(project, from, text) : [],
							)
						: []),
				];

				if (loose.length === 0) return [];

				const callees = yield* calleesOf(module);
				const starts = [
					idOf(from),
					...callees.paths.map((callee) => workspace.canonical(callee)),
				];
				const modulesFrom = (edges: (name: string) => Iterable<string>) =>
					new Set(starts.flatMap((start) => reachFrom(start, edges)));
				const supplies = [...modulesFrom((name) => scanned.get(name)?.edges ?? [])].some(
					(name) => {
						const other = scanned.get(name);

						return other?.holdsLoader || other?.isSupplied;
					},
				);

				if (supplies) return loose;

				// A caller or an installed package can pass a loader too.
				const isConnected =
					callees.isUnknown ||
					callees.paths.some(
						(callee) =>
							reader.pathOf(callee) === undefined && !platformPattern.test(callee),
					) ||
					[...modulesFrom((name) => links.get(name) ?? [])].some((name) => {
						const other = scanned.get(name);

						return other?.holdsLoader || other?.isSupplied || other?.isOpaque;
					});

				return isConnected ? exact : [];
			});

		/** A module as one project sees it, or as another project does when this one skips it. */
		const moduleAt = (project: Project | undefined, path: string) => {
			const first = project === undefined ? undefined : scans.get(project);

			for (const found of [...(first === undefined ? [] : [first]), ...scans.values()]) {
				const module = found.scanned.get(idOf(path));

				if (module !== undefined) return { scan: found, module };
			}

			return undefined;
		};

		const filesOf = (from: string, { paths = [], text }: Specifier) =>
			runtime.filesOf(
				from,
				text,
				paths.flatMap((path) => reader.pathOf(path) ?? []),
			);

		const loadedBy = (from: Scan, module: Scanned) =>
			Effect.gen(function* () {
				const files: Array<string> = [];
				let unknown: string | undefined;

				for (const specifier of module.specifiers) {
					if (specifier.isErased) continue;

					const found = yield* filesOf(module.from, specifier);
					files.push(...found);

					if (found.length === 0 && isWorkspaceLoad(reader, module.project, specifier))
						unknown ??= specifier.text;
				}

				return {
					files,
					removable: (yield* loadable(from, module)).filter(
						(path) => path !== module.from,
					),
					unknown,
				} satisfies Loaded;
			});

		/** Reads a file that no project includes as text, so any quoted path can be a load. */
		const loadedByText = (from: string, text: string) =>
			Effect.gen(function* () {
				const names = quoted(text);
				const files = yield* Effect.forEach(names, (name) =>
					runtime.filesOf(from, name, []),
				);
				const passesLoader = loaderPattern.test(text);

				return {
					files: files.flat(),
					removable: names.flatMap((name) => [
						...named(from, name),
						...(passesLoader ? similar(name) : []),
					]),
					unknown: undefined,
				} satisfies Loaded;
			});

		const loaded = new Map<Scanned | string, Loaded>();

		const loadsFrom = (project: Project | undefined, path: string) =>
			Effect.gen(function* () {
				const found = moduleAt(project, path);
				const known = loaded.get(found?.module ?? path);

				if (known !== undefined) return known;

				const text =
					found === undefined && codePattern.test(path)
						? yield* runtime.textOf(path)
						: undefined;
				const loads =
					found === undefined
						? yield* loadedByText(path, text ?? "")
						: yield* loadedBy(found.scan, found.module);
				loaded.set(found?.module ?? path, loads);

				return loads;
			});

		/** Adds a module to the evidence. */
		const record = (project: Project, path: string) =>
			Effect.gen(function* () {
				const found = moduleAt(project, path);

				if (found !== undefined) {
					yield* reader.accept(found.module.project, found.module.file);

					return;
				}

				const text = yield* runtime.textOf(path);

				if (text !== undefined) reader.record(path, text);
			});

		return {
			/** The modules that load each of these files, with an entry for every file. */
			importersOf: (pending: ReadonlyArray<string>) =>
				Effect.gen(function* () {
					const importers = new Map(pending.map((path) => [path, new Set<string>()]));

					for (const [project, current] of pending.length === 0 ? [] : scans) {
						for (const module of current.scanned.values()) {
							const { file, from, specifiers } = module;
							const targets = new Set(yield* loadable(current, module));

							for (const { paths, text } of specifiers) {
								// The compiler can stop at declarations of another file.
								const found =
									paths === undefined
										? candidates(project, from, text)
										: [
												...paths.flatMap(
													(path) => reader.pathOf(path) ?? [],
												),
												...mapped(text),
											];

								for (const path of found) targets.add(path);
							}

							// Removing a file also removes what it loads itself.
							const found = [...targets].flatMap((path) =>
								path === from ? [] : (importers.get(path) ?? []),
							);

							if (found.length === 0) continue;

							const { path } = yield* reader.accept(project, file);

							if (path !== undefined)
								for (const importer of found) importer.add(path);
						}
					}

					return new Map(
						Array.from(importers, ([path, found]) => [
							path,
							Arr.sort(found, Order.String),
						]),
					);
				}),

			/**
			 * Follows everything that an import in `from` loads in the workspace and adds it to
			 * the evidence. A module cannot run when a file it loads is gone, whichever names it
			 * uses. It gives the first problem, or `undefined` when all of it stays.
			 */
			findBroken: (
				project: Project,
				from: string,
				specifier: string,
				isRemovable: (path: string) => boolean,
			) =>
				Effect.gen(function* () {
					const start = moduleAt(project, from)?.module.specifiers.find(
						({ isErased, text }) => text === specifier && !isErased,
					);

					if (start === undefined) return undefined;

					const files = yield* filesOf(from, start);
					const sources = new Map(files.map((path) => [path, from]));
					let unknown: Broken | undefined =
						files.length === 0 && isWorkspaceLoad(reader, project, start)
							? { kind: "unknown", specifier, from }
							: undefined;

					for (const [path, source] of sources) {
						if (isRemovable(path))
							return { kind: "removable", path, from: source } satisfies Broken;

						yield* record(project, path);
						const loads = yield* loadsFrom(project, path);
						const [removed] = loads.removable;

						if (removed !== undefined)
							return {
								kind: "removable",
								path: removed,
								from: path,
							} satisfies Broken;

						if (loads.unknown !== undefined)
							unknown ??= { kind: "unknown", specifier: loads.unknown, from: path };

						for (const file of loads.files)
							if (!sources.has(file)) sources.set(file, path);
					}

					return unknown;
				}),

			/**
			 * Where the imports of these files lead. A new file or manifest can change that
			 * without an edit to any of them.
			 */
			targetsOf: (paths: Iterable<string>) =>
				Effect.gen(function* () {
					const targets = new Map<string, ReadonlyArray<Target>>();

					for (const path of paths) {
						if (!codePattern.test(path) || isDeclarationFile(path)) continue;

						const found = new Map<string, Target>();
						const add = (specifier: string, target: string) =>
							found.set(JSON.stringify([specifier, target]), { specifier, target });
						let isScanned = false;

						for (const [project, { scanned }] of scans) {
							const module = scanned.get(idOf(path));

							if (module === undefined) continue;

							isScanned = true;
							yield* reader.accept(project, module.file);
							const loads = yield* loadsFrom(project, path);

							for (const target of [...loads.files, ...loads.removable])
								add("", target);

							for (const { paths: resolved = [], text } of module.specifiers) {
								for (const name of resolved) {
									const target = reader.pathOf(name);
									add(text, target ?? workspace.canonical(name));

									if (target === undefined) continue;

									// A manifest decides whether a module is a public entry.
									for (const { directory } of yield* runtime.packagesAround(
										target,
									))
										add(text, ReleaseSource.join(directory, "package.json"));
								}
							}
						}

						if (!isScanned) {
							for (const target of (yield* loadsFrom(undefined, path)).files)
								add("", target);
						}

						targets.set(path, [...found.values()]);
					}

					return targets;
				}),
		};
	});

export type Graph = Effect.Success<ReturnType<typeof makeGraph>>;
