import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node, SourceFile } from "typescript/ast";
import { isPropertyAccessExpression, isStringLiteralLikeNode, SyntaxKind } from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Target } from "./evidence.ts";
import type { LoaderOrigins } from "./loader-origins.ts";
import { originsOf } from "./loader-origins.ts";
import { loadsOf } from "./loads.ts";
import { hasAliasPrefix, isAliasLike } from "./module-map.ts";
import type { Reader } from "./reader.ts";
import { ask } from "./reader.ts";
import { isBuiltin, makeRuntimeFiles } from "./runtime-files.ts";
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
	/** Whether a loader with an unproven origin gets a relative path, which could be any file. */
	readonly isUnbounded: boolean;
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
	/** Where the loaders that it holds or is given start. */
	readonly origins: LoaderOrigins;
	/** Whether it uses code that analysis does not read, which could be a loader. */
	readonly isOpaque: boolean;
};

/** The loader that a module can use. `possible` means that only a caller could pass one. */
type Loader = LoaderOrigins & { readonly kind: "supplied" | "possible" | "none" };

const holdsAny = ({ holdsLoader, isSupplied }: Scanned) => holdsLoader || isSupplied;

/** The scanned modules of one project, by canonical path. */
type Scan = {
	readonly scanned: ReadonlyMap<string, Scanned>;
	/** The modules on both sides of each edge. */
	readonly links: ReadonlyMap<string, ReadonlySet<string>>;
};

/** Whether text mentions a loader in any other way than to call `require` directly. */
const loaderPattern = /createRequire|\brequire\b(?!\s*\(\s*["'`])/;
const codePattern = /\.[cm]?[jt]sx?$/;

/** The specifiers that text imports or requires. */
const importPattern =
	/(?:\brequire(?:\.resolve)?|(?<![.\w$])(?:from|import))(?:[\s(]|\/\*(?:(?!\*\/)[\s\S])*\*\/)*(["'`])((?:(?!\1)[^\n])+)\1/g;

/** The first argument of every call. */
const callPattern = /[\w$)\]]\s*\(\s*(["'`])((?:(?!\1)[^\n])+)\1/g;

/** Whether an argument is more than a prefix such as `./`, which code compares paths with. */
const namesFile = (text: string) => /[^./]/.test(text);

/** An import or export of types only. A default import can have the name `type`. */
const erasedPattern = /\b(?:import|export)\s+type\s+(?!from\b)[^"'`;]*["'`][^"'`]*["'`]/g;

// Declarations of the language and of Node, whose only loaders `loadsOf` finds by name.
const platformPattern = /\/node_modules\/@types\/node\/|\/lib\.[^/]*\.d\.ts$/;

const mergeOrigins = (all: ReadonlyArray<LoaderOrigins>): LoaderOrigins => ({
	paths: [...new Set(all.flatMap(({ paths }) => paths))],
	isUnbounded: all.some(({ isUnbounded }) => isUnbounded),
});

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

/** The text between each two quotes of one kind, which includes every specifier. */
const quoted = (text: string) =>
	Array.from(text.matchAll(/(?=(["'`])((?:(?!\1)[^\n])+)\1)/g), ([, , found = ""]) => found);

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
			// Only a package's own modules can use such a name, and lookup finds those files.
			if (specifier.startsWith("#")) return [];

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

		/** Whether an unresolved specifier could be an alias. Without a config, any name could be. */
		const couldBeAlias = (project: Project, from: string, specifier: string) =>
			Effect.gen(function* () {
				if (isBuiltin(specifier)) return false;

				if (isAliasLike(project, specifier)) return true;

				if (project.configFileName !== undefined) return false;

				return (yield* runtime.resolve(from, specifier, undefined)).status === "unknown";
			});

		/** The removable files that a specifier could name when the compiler did not resolve it. */
		const candidates = (project: Project, from: string, specifier: string) =>
			Effect.gen(function* () {
				if (isRelative(specifier)) return named(from, specifier);

				return (yield* couldBeAlias(project, from, specifier))
					? removable
					: [...similar(specifier), ...mapped(specifier)];
			});

		/** Finds what a specifier loads from each of these modules. */
		const resolveFrom = (paths: ReadonlyArray<string>, specifier: string) =>
			Effect.map(
				Effect.forEach(paths, (path) => runtime.resolve(path, specifier, undefined)),
				(found) => ({
					files: found.flatMap(({ files }) => files),
					statuses: found.map(({ status }) => status),
				}),
			);

		const mentioned = new Map<
			string,
			Pick<Loaded, "unknown" | "isUnbounded"> & { readonly files: ReadonlySet<string> }
		>();

		/**
		 * The files that the text of a module names. Any quoted path can be a load. `unknown`
		 * is an import of a workspace file that analysis cannot find.
		 */
		const namedInText = (from: string, text: string) =>
			Effect.gen(function* () {
				const known = mentioned.get(from);

				if (known !== undefined) return known;

				const files = new Set<string>();
				let unknown: string | undefined;
				let isUnbounded = false;
				const passesLoader = loaderPattern.test(text);
				const origins = passesLoader
					? originsOf(from, text)
					: { paths: [from], isUnbounded: false };

				for (const name of quoted(text))
					for (const origin of origins.paths)
						for (const file of yield* runtime.resolveMention(origin, name))
							files.add(file);

				const code = text.replace(erasedPattern, "");

				// Only here can a name stand for a workspace package that has another name.
				for (const [, , name = ""] of code.matchAll(importPattern)) {
					const found = yield* resolveFrom(origins.paths, name);

					for (const file of found.files) files.add(file);

					if (
						found.statuses.every((status) => status === "absent") ||
						// An escape hides the name, and only a project can resolve an alias.
						(found.statuses.includes("unknown") &&
							(name.includes("\\") || hasAliasPrefix(name)))
					)
						unknown ??= name;
				}

				for (const [, , name = ""] of passesLoader ? code.matchAll(callPattern) : []) {
					const found = yield* resolveFrom(origins.paths, name);

					for (const file of found.files) files.add(file);

					if (!namesFile(name)) continue;

					if (found.statuses.every((status) => status === "absent")) unknown ??= name;

					if (origins.isUnbounded && isRelative(name)) {
						unknown ??= name;
						isUnbounded = true;
					}
				}

				const found = { files, isUnbounded, unknown };
				mentioned.set(from, found);

				return found;
			});

		/** Whether files that no project includes could pass on a loader, with all they load. */
		const readOutside = (start: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const paths = new Set(start);
				const origins: Array<LoaderOrigins> = [];

				for (const path of paths) {
					const text = codePattern.test(path) ? yield* runtime.textOf(path) : undefined;

					if (text === undefined) continue;

					if (loaderPattern.test(text)) origins.push(originsOf(path, text));

					for (const next of (yield* namedInText(path, text)).files) paths.add(next);
				}

				return { paths: [...paths], origins };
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
				const supplied: Array<LoaderOrigins> = [];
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

					for (const path of paths ?? []) {
						if (reader.pathOf(path) !== undefined) edges.push(path);
						else if (!platformPattern.test(path)) isOpaque = true;
					}

					// The compiler does not load what a TypeScript file requires.
					// It can also give the path of a link to a package instead of the package.
					const resolved = paths?.flatMap((path) => reader.pathOf(path) ?? []);
					const { files, status } =
						resolved === undefined || resolved.length === 0
							? yield* runtime.resolve(from, text, resolved)
							: { files: [], status: "found" };
					specifiers.push({ text, paths, isErased: isErasedImport(node) });
					const outside = files.filter((path) => !sources.has(keyOf(workspace, path)));
					const found = yield* readOutside(outside);
					edges.push(
						...files.flatMap((path) => sources.get(keyOf(workspace, path)) ?? []),
						...found.paths.map(workspace.absolute),
					);
					supplied.push(...found.origins);

					// A missing file could pass on any loader.
					if (status === "absent") supplied.push({ paths: [], isUnbounded: true });

					isOpaque ||= !isRelative(text) && status !== "found" && !isBuiltin(text);
				}

				return {
					project,
					file,
					from,
					loads,
					specifiers,
					edges: edges.map((path) => workspace.canonical(path)),
					holdsLoader,
					isSupplied: supplied.length > 0,
					origins: mergeOrigins([
						...(holdsLoader ? [originsOf(from, file.text)] : []),
						...supplied,
					]),
					isOpaque,
				} satisfies Scanned;
			});

		const scans = new Map<Project, Scan>();

		for (const project of projects) {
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

		const loaders = new Map<Scanned, Loader>();

		/** Whether a loader reaches a module, by its own modules or possibly by others. */
		const loaderOf = ({ links, scanned }: Scan, module: Scanned) =>
			Effect.gen(function* () {
				const known = loaders.get(module);

				if (known !== undefined) return known;

				const callees = yield* calleesOf(module);
				const starts = [
					idOf(module.from),
					...callees.paths.map((callee) => workspace.canonical(callee)),
				];
				const modulesFrom = (edges: (name: string) => Iterable<string>) =>
					[...new Set(starts.flatMap((start) => reachFrom(start, edges)))].flatMap(
						(name) => scanned.get(name) ?? [],
					);
				const suppliers = modulesFrom((name) => scanned.get(name)?.edges ?? []).filter(
					holdsAny,
				);
				// A caller or an installed package can pass a loader too.
				const connected =
					suppliers.length > 0 ? [] : modulesFrom((name) => links.get(name) ?? []);
				const isConnected =
					callees.isUnknown ||
					callees.paths.some(
						(callee) =>
							reader.pathOf(callee) === undefined && !platformPattern.test(callee),
					) ||
					connected.some((other) => holdsAny(other) || other.isOpaque);
				const { isUnbounded, paths } = mergeOrigins([
					{ paths: [module.from], isUnbounded: false },
					...[...suppliers, ...connected.filter(holdsAny)].map(({ origins }) => origins),
				]);
				const found: Loader = {
					kind: suppliers.length > 0 ? "supplied" : isConnected ? "possible" : "none",
					paths,
					isUnbounded,
				};
				loaders.set(module, found);

				return found;
			});

		/** The removable files that a loader could load for a module. */
		const loadable = (scanOf: Scan, module: Scanned) =>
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
				// Here a loader can get its specifier from any constant of the file.
				const constants = module.holdsLoader
					? strings.filter((text) => /^\S+$/.test(text))
					: [];
				const possible = yield* Effect.forEach([...calls, ...constants], (text) =>
					candidates(project, from, text),
				);
				const loose = [
					...possible.flat(),
					...calls.flatMap(similar),
					...strings.flatMap((text) => [...named(from, text), ...similar(text)]),
				];

				if (loose.length === 0) return [];

				const { kind } = yield* loaderOf(scanOf, module);

				if (kind === "supplied") return loose;

				return kind === "possible" ? exact : [];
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

		/** Finds what a specifier loads. `isMissing` means that it could load an unknown file. */
		const resolve = (
			project: Project,
			from: string,
			{ paths, text }: Pick<Specifier, "paths" | "text">,
		) =>
			Effect.map(
				runtime.resolve(
					from,
					text,
					paths?.flatMap((path) => reader.pathOf(path) ?? []),
				),
				({ files, status }) => ({
					files,
					status,
					isMissing:
						status === "absent" ||
						status === "unknown" ||
						// An alias can have the name of an installed package.
						(status === "outside" &&
							paths === undefined &&
							!isBuiltin(text) &&
							isAliasLike(project, text)),
				}),
			);

		const loadedBy = (scanOf: Scan, module: Scanned) =>
			Effect.gen(function* () {
				const { from, loads, project, specifiers } = module;
				const files: Array<string> = [];
				let unknown: string | undefined;

				for (const specifier of specifiers) {
					if (specifier.isErased) continue;

					const found = yield* resolve(project, from, specifier);
					files.push(...found.files);

					if (found.isMissing) unknown ??= specifier.text;
				}

				const loader = yield* loaderOf(scanOf, module);
				let isUnbounded = false;
				const calls = [
					...loads.required.map(({ specifier }) => ({
						text: specifier.text,
						isLoader: true,
					})),
					...loads.others.map(({ specifier }) => ({
						text: specifier.text,
						isLoader: false,
					})),
				];

				for (const { isLoader, text } of loader.kind === "supplied" ? calls : []) {
					const found = yield* Effect.forEach(loader.paths, (path) =>
						resolve(project, path, { paths: undefined, text }),
					);
					files.push(...found.flatMap((result) => result.files));

					// Any other function can take a string that names no module.
					if (
						isLoader
							? found.every(({ isMissing }) => isMissing)
							: namesFile(text) && found.every(({ status }) => status === "absent")
					)
						unknown ??= text;

					if (loader.isUnbounded && isRelative(text) && namesFile(text)) {
						unknown ??= text;
						isUnbounded = true;
					}
				}

				const mentions = {
					supplied: loads.strings,
					possible: calls,
					none: [],
				}[loader.kind];

				for (const { text } of mentions)
					for (const path of loader.paths)
						files.push(...(yield* runtime.resolveMention(path, text)));

				return {
					files,
					removable: (yield* loadable(scanOf, module)).filter((path) => path !== from),
					unknown,
					isUnbounded,
				} satisfies Loaded;
			});

		/** Reads a file that no project includes as text, so any quoted path can be a load. */
		const loadedByText = (from: string, text: string) =>
			Effect.gen(function* () {
				const names = quoted(text);
				const { files, isUnbounded, unknown } = yield* namedInText(from, text);
				const passesLoader = loaderPattern.test(text);

				return {
					files: [...files],
					removable: names.flatMap((name) => [
						...named(from, name),
						...(passesLoader ? similar(name) : []),
					]),
					unknown,
					isUnbounded,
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
		const record = (project: Project | undefined, path: string) =>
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

					/** Notes the pending files that a module loads, if there are any. */
					const attribute = (from: string, targets: Iterable<string>) => {
						let isImporter = false;

						for (const path of targets) {
							// Removing a file also removes what it loads itself.
							const found = path === from ? undefined : importers.get(path);
							found?.add(from);
							isImporter ||= found !== undefined;
						}

						return isImporter;
					};
					const outside = new Set<string>();

					for (const [project, current] of pending.length === 0 ? [] : scans) {
						for (const module of current.scanned.values()) {
							const { file, from, specifiers } = module;
							const loads = yield* loadsFrom(project, from);
							const targets = new Set([
								...loads.files,
								...loads.removable,
								...(loads.isUnbounded ? pending : []),
							]);

							for (const path of loads.files)
								if (moduleAt(project, path) === undefined) outside.add(path);

							for (const { paths, text } of specifiers) {
								const found =
									paths === undefined
										? yield* candidates(project, from, text)
										: [
												...(yield* Effect.forEach(
													paths.flatMap(
														(path) => reader.pathOf(path) ?? [],
													),
													runtime.identify,
												)),
												// The compiler can stop at declarations of another file.
												...mapped(text),
											];

								for (const path of found) targets.add(path);
							}

							if (attribute(from, targets)) yield* reader.accept(project, file);
						}
					}

					// No project scans these files, and they can stay after their importer goes.
					for (const from of outside) {
						const loads = yield* loadsFrom(undefined, from);

						for (const path of loads.files)
							if (moduleAt(undefined, path) === undefined) outside.add(path);

						if (
							attribute(from, [
								...loads.files,
								...loads.removable,
								...(loads.isUnbounded ? pending : []),
							])
						)
							yield* record(undefined, from);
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

					const { files, isMissing } = yield* resolve(project, from, start);
					const sources = new Map(files.map((path) => [path, from]));
					let unknown: Broken | undefined = isMissing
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
						const addLoads = ({ files, removable: removed, unknown }: Loaded) => {
							for (const target of [...files, ...removed]) add("", target);

							// The module stands for the file that is missing.
							if (unknown !== undefined) add("", path);
						};
						let isScanned = false;

						for (const [project, { scanned }] of scans) {
							const module = scanned.get(idOf(path));

							if (module === undefined) continue;

							isScanned = true;
							yield* reader.accept(project, module.file);
							addLoads(yield* loadsFrom(project, path));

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

						if (!isScanned) addLoads(yield* loadsFrom(undefined, path));

						targets.set(path, [...found.values()]);
					}

					return targets;
				}),
		};
	});

export type Graph = Effect.Success<ReturnType<typeof makeGraph>>;
