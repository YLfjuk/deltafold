import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node, SourceFile } from "typescript/ast";
import { isPropertyAccessExpression, isStringLiteralLikeNode, SyntaxKind } from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import { loadsOf } from "./loads.ts";
import type { ModuleMap } from "./module-map.ts";
import { isAliasLike, readModuleMap, targetsOf } from "./module-map.ts";
import type { Reader } from "./reader.ts";
import { ask, isDeclarationFile } from "./reader.ts";
import { isRelative } from "./syntax.ts";

const concurrency = 8;

const withoutExtension = (path: string) =>
	path.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

const keyOf = (workspace: TypeScript.Workspace, path: string) =>
	withoutExtension(workspace.canonical(workspace.absolute(path)));

/** Whether an unresolved specifier could be an alias. Without a config, any name could be. */
const couldBeAlias = (project: Project, specifier: string) =>
	isAliasLike(project, specifier) ||
	(project.configFileName === undefined && !specifier.startsWith("node:"));

/** A package that contains a pending file, so its manifest can point to the file. */
type Enclosing = { readonly directory: string; readonly manifest: ModuleMap };

const enclosingPackages = (workspace: TypeScript.Workspace, pending: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const found = new Map<string, Enclosing | undefined>();

		for (const path of pending) {
			let directory = ReleaseSource.dirname(path);

			while (!found.has(directory)) {
				const text = yield* workspace
					.read(ReleaseSource.join(directory, "package.json"))
					.pipe(Effect.orElseSucceed(() => ""));
				const manifest = readModuleMap(text.replace(/^\uFEFF/, ""));
				found.set(directory, manifest && { directory, manifest });
				directory = ReleaseSource.dirname(directory);
			}
		}

		return [...found.values()].filter((entry) => entry !== undefined);
	});

/** What one module says about the modules it loads and the loaders it can hold. */
type Scanned = {
	readonly project: Project;
	readonly file: SourceFile;
	/** Root-relative. */
	readonly from: string;
	readonly loads: ReturnType<typeof loadsOf>;
	/** The specifiers that load relative to this file, with the files they resolve to. */
	readonly specifiers: ReadonlyArray<{
		readonly text: string;
		readonly paths: ReadonlyArray<string> | undefined;
	}>;
	/** The workspace modules it loads. */
	readonly edges: ReadonlyArray<string>;
	/** Whether it creates a loader or passes one on. */
	readonly holdsLoader: boolean;
	/** Whether it uses code that analysis does not read, which could be a loader. */
	readonly isOpaque: boolean;
};

// Declarations of the language and of Node, whose only loaders `loadsOf` finds by name.
const platformPattern = /\/node_modules\/@types\/node\/|\/lib\.[^/]*\.d\.ts$/;

/** Every module that these modules reach. */
const reachFrom = (start: string, edges: (path: string) => Iterable<string>) => {
	const reached = new Set([start]);

	for (const path of reached) for (const next of edges(path)) reached.add(next);

	return [...reached];
};

/** The files that declare the functions a module calls, such as a global loader. */
const calleesOf = ({ file, loads, project }: Scanned) =>
	Effect.gen(function* () {
		const names = [...loads.required, ...loads.others].map(({ callee }) =>
			isPropertyAccessExpression(callee) ? callee.name : callee,
		);
		const symbols =
			names.length === 0 ? [] : yield* ask(() => project.checker.getSymbolAtLocation(names));

		return symbols.flatMap((symbol) =>
			(symbol?.declarations ?? []).flatMap(({ path }) => (path === file.path ? [] : path)),
		);
	});

/**
 * Finds the modules of the loaded projects that import or require each pending file. The
 * compiler does not resolve every specifier: it skips `require` in TypeScript files, and a
 * file that no config includes has no `paths`. A specifier that could name a pending file
 * counts as an import of it.
 *
 * A loader can also arrive under any name from another module. Analysis does not follow the
 * value: it asks whether any module that the file is connected to could have supplied one.
 */
export const findImporters = (
	workspace: TypeScript.Workspace,
	reader: Reader,
	projects: ReadonlyArray<Project>,
	pending: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const importers = new Map(pending.map((path) => [path, new Set<string>()]));
		const keys = pending.map((path) => ({ path, key: keyOf(workspace, path) }));

		const packages = yield* enclosingPackages(workspace, pending);
		const pathsOf = (matches: (key: string) => boolean) =>
			keys.flatMap(({ key, path }) => (matches(key) ? path : []));

		/** Follows the manifest of each package around the files, under all conditions. */
		const mapped = (specifier: string) => {
			const targets = new Set(
				packages.flatMap(({ directory, manifest }) =>
					targetsOf(manifest, specifier).map((target) =>
						keyOf(workspace, ReleaseSource.join(directory, target)),
					),
				),
			);

			return pathsOf((key) => targets.has(key));
		};

		/** Matches by the last segment, for a path from an unknown directory. */
		const similar = (specifier: string) => {
			const path = withoutExtension(specifier.replaceAll("\\", "/").replace(/\/$/, ""));
			const [, segment] = /\/([^/]+)$/.exec(path) ?? [];

			if (/(?:^|\/)\.{1,2}$/.test(path))
				return pending.filter((file) => /\/index\.[^/]+$/.test(file));

			return segment === undefined
				? []
				: pathsOf((key) => key.endsWith(`/${workspace.canonical(segment)}`));
		};

		/** The pending files that a specifier names from this module or through a package. */
		const named = (from: string, specifier: string) => {
			if (!isRelative(specifier)) return mapped(specifier);

			const target = keyOf(
				workspace,
				ReleaseSource.join(ReleaseSource.dirname(from), specifier),
			);

			return pathsOf((key) => key === target);
		};

		/** The pending files that a specifier could name when the compiler did not resolve it. */
		const candidates = (project: Project, from: string, specifier: string) => {
			if (isRelative(specifier)) return named(from, specifier);

			return couldBeAlias(project, specifier)
				? pending
				: [...similar(specifier), ...mapped(specifier)];
		};

		const scan = (project: Project, fileName: string, sources: ReadonlyMap<string, string>) =>
			Effect.gen(function* () {
				const file = yield* ask(() => project.program.getSourceFile(fileName));
				const from = reader.pathOf(fileName);

				if (file === undefined || from === undefined) return undefined;

				const { checker, program } = project;
				const isLocal = (name: Identifier) =>
					Effect.map(
						reader.symbolAt({ path: from, file, project }, name),
						(symbol) =>
							symbol?.declarations.some(
								({ kind, path }) =>
									path === file.path &&
									kind !== SyntaxKind.SourceFile &&
									kind !== SyntaxKind.ExportSpecifier,
							) === true,
					);
				const loads = loadsOf(file);
				const nodes = [...file.imports.filter(isStringLiteralLikeNode), ...loads.dynamic];
				let holdsLoader = loads.creates;
				let isOpaque = isDeclarationFile(fileName);

				for (const { callee, specifier } of loads.required)
					if (!(yield* isLocal(callee))) nodes.push(specifier);

				for (const name of loads.passed) holdsLoader ||= !(yield* isLocal(name));

				const symbols =
					nodes.length === 0 ? [] : yield* ask(() => checker.getSymbolAtLocation(nodes));
				const specifiers: Array<Scanned["specifiers"][number]> = [];
				const edges: Array<string> = [];

				for (const [index, node] of nodes.entries()) {
					const { text } = node;
					const paths =
						symbols[index]?.declarations.map((handle) => handle.path) ??
						(yield* ask(() =>
							program.getResolvedModuleFromModuleSpecifier(node, fileName),
						).pipe(Effect.map((module) => module && [module.resolvedFileName])));
					specifiers.push({ text, paths });

					for (const path of paths ?? []) {
						if (reader.pathOf(path) !== undefined) edges.push(path);
						else if (!platformPattern.test(path)) isOpaque = true;
					}

					if (paths !== undefined || text.startsWith("node:")) continue;

					// The compiler does not load what a TypeScript file requires.
					const module = isRelative(text)
						? sources.get(
								keyOf(
									workspace,
									ReleaseSource.join(ReleaseSource.dirname(from), text),
								),
							)
						: undefined;

					if (module !== undefined) edges.push(module);
					else if (isRelative(text)) holdsLoader = true;
					else isOpaque = true;
				}

				return {
					project,
					file,
					from,
					loads,
					specifiers,
					edges: edges.map((path) => workspace.canonical(path)),
					holdsLoader,
					isOpaque,
				} satisfies Scanned;
			});

		for (const project of pending.length === 0 ? [] : projects) {
			const names = yield* ask(() => project.program.getSourceFileNames());
			const local = names.filter((name) => reader.pathOf(name) !== undefined);
			const sources = new Map(local.map((name) => [keyOf(workspace, name), name]));
			const scanned = new Map<string, Scanned>();

			for (const [index, found] of (yield* Effect.forEach(
				local,
				(name) => scan(project, name, sources),
				{ concurrency },
			)).entries()) {
				const name = local[index];

				if (found !== undefined && name !== undefined)
					scanned.set(workspace.canonical(name), found);
			}

			const links = new Map<string, Set<string>>();

			for (const [path, { edges }] of scanned) {
				for (const edge of edges) {
					links.set(path, (links.get(path) ?? new Set()).add(edge));
					links.set(edge, (links.get(edge) ?? new Set()).add(path));
				}
			}

			/** The pending files that a loader from another module could load for this one. */
			const loadable = (path: string, module: Scanned) =>
				Effect.gen(function* () {
					const { from, loads } = module;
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
					const starts = [path, ...callees.map((callee) => workspace.canonical(callee))];
					const modulesFrom = (edges: (name: string) => Iterable<string>) =>
						new Set(starts.flatMap((start) => reachFrom(start, edges)));
					const supplies = [
						...modulesFrom((name) => scanned.get(name)?.edges ?? []),
					].some((name) => scanned.get(name)?.holdsLoader);

					if (supplies) return loose;

					// A caller or an installed package can pass a loader too.
					const isConnected =
						callees.some(
							(callee) =>
								reader.pathOf(callee) === undefined &&
								!platformPattern.test(callee),
						) ||
						[...modulesFrom((name) => links.get(name) ?? [])].some((name) => {
							const other = scanned.get(name);

							return other?.holdsLoader || other?.isOpaque;
						});

					return isConnected ? exact : [];
				});

			for (const [key, module] of scanned) {
				const { file, from, specifiers } = module;
				const targets = new Set(yield* loadable(key, module));

				for (const { paths, text } of specifiers) {
					// The compiler can resolve to declarations while the program loads another file.
					const found =
						paths === undefined
							? candidates(project, from, text)
							: [
									...paths.flatMap((path) => reader.pathOf(path) ?? []),
									...mapped(text),
								];

					for (const path of found) targets.add(path);
				}

				const found = [...targets].flatMap((path) => importers.get(path) ?? []);

				if (found.length === 0) continue;

				const { path } = yield* reader.accept(project, file);

				if (path === undefined) continue;

				// Removing a file also removes what it loads itself.
				for (const importer of found)
					if (importer !== importers.get(path)) importer.add(path);
			}
		}

		return new Map(
			Array.from(importers, ([path, found]) => [path, Arr.sort(found, Order.String)]),
		);
	});
