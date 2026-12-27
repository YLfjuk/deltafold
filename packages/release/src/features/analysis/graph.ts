import { Array as Arr, Effect, Order } from "effect";
import type { SourceFile } from "typescript/ast";
import { isStringLiteralLikeNode, SyntaxKind } from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import { localOf } from "./bindings.ts";
import { boundLoadsOf } from "./bound-loads.ts";
import type { References } from "./contract.ts";
import type { Target } from "./evidence.ts";
import { HiddenSearchLimit, isInHidden, makeHiddenFiles } from "./hidden-files.ts";
import { loadsOf } from "./loads.ts";
import type { Literal } from "./mentions.ts";
import {
	buildsStrings,
	couldLoad,
	fileNamesIn,
	literalsInJson,
	literalsOf,
	loadsValues,
	namesCreator,
	namesFile,
	passesLoader,
	preloads,
	pathsInJson,
	spellingsOf,
	tokensOf,
} from "./mentions.ts";
import {
	hasAliasPrefix,
	isAliasLike,
	matchesPaths,
	packageNameOf,
	resolvesByPaths,
} from "./module-map.ts";
import type { OwnLoads } from "./own-loads.ts";
import { ownLoadsOf } from "./own-loads.ts";
import type { Reader } from "./reader.ts";
import { ask } from "./reader.ts";
import { hasCodeExtension, isModule, makeReferences } from "./references.ts";
import type { Loadable, Resolved, RuntimeFiles } from "./runtime-files.ts";
import { isBuiltin, isWorkspacePath } from "./runtime-files.ts";
import { isAbsolute, isDeclarationFile, isErasedImport, isRelative } from "./syntax.ts";
import { canonicalPath, isPlainJson } from "./workspace-scan.ts";

const concurrency = 8;
/**
 * More link paths to one file than this are taken for a circular link. Analysis then reports
 * that it could not read everything, because a path that it skips could lead anywhere.
 */
const maximumRoutes = 16;

type Specifier = {
	readonly text: string;
	/**
	 * Root-relative, or absolute for an installed file or one outside the root. Absent when the
	 * compiler did not resolve the specifier.
	 */
	readonly paths: ReadonlyArray<string> | undefined;
	/** The paths of links by which the compiler reads workspace files among them. */
	readonly links: ReadonlyArray<string>;
	/** Whether only a `declare module` describes it, which shows no file. */
	readonly isDeclared: boolean;
	/** Whether it only imports types, so it loads nothing. */
	readonly isErased: boolean;
};

/** What one string of a module loads when the module runs. */
type Load = {
	readonly specifier: string;
	readonly files: ReadonlyArray<Loadable>;
	readonly inputs: Resolved["inputs"];
	/** Whether it could load a file that analysis cannot find. */
	readonly isMissing: boolean;
	/** Whether the module itself loads it. Otherwise it is a string that a loader could use. */
	readonly isCertain: boolean;
};

/** Where analysis could not follow everything. `limit` is set when it stopped at a limit. */
type Unread = { readonly path: string; readonly limit: number | undefined };

/** Why a module could stop working after a release. */
export type Broken =
	| { readonly kind: "removable"; readonly path: string; readonly from: string }
	| { readonly kind: "unknown"; readonly specifier: string; readonly from: string }
	/** The module can make a loader that does not start at the module. */
	| { readonly kind: "elsewhere"; readonly from: string };

type Scanned = {
	readonly project: Project;
	readonly file: SourceFile;
	/** Root-relative. A file that the compiler reads through `node_modules` has its real path. */
	readonly from: string;
	/** The paths of links by which the compiler reads it. A loader can start there too. */
	readonly links: ReadonlyArray<string>;
	/** The specifiers that load relative to this file. */
	readonly specifiers: ReadonlyArray<Specifier>;
	/** Other strings that it gives to a loader that starts at this file. */
	readonly own: OwnLoads;
};

const nothing = { files: [], inputs: [] } as const;

const isJson = (path: string) => /\.json$/i.test(path);

/** Whether a string looks like a path, and not only like a word. */
const isPathLike = (text: string) => /[\\/]/.test(text) || spellingsOf(text).some(isJson);

const sorted = (paths: Iterable<string>) => Arr.sort(new Set(paths), Order.String);

const pathsIn = (paths: Specifier["paths"]) => paths?.filter(isWorkspacePath);

/** The path of the link by which the compiler reads a workspace file, if it uses one. */
const linksOf = (reader: Reader, fileName: string) =>
	reader.pathOf(fileName) === undefined ? [reader.readableOf(fileName)] : [];

/**
 * Whether a path is a declaration file that the package of a name does not have itself, such as
 * one in `@types`. It shows nothing about the code that loads. A `declare module` can also name
 * a module that only some runtimes have, so that counts only in the types of the same package.
 */
const isForeignType = (path: string, name: string, isDeclared: boolean) => {
	if (isRelative(name) || isWorkspacePath(path) || !isDeclarationFile(path)) return false;

	const [, inside = ""] = /^.*\/node_modules\/(.*)$/.exec(path) ?? [];
	const owner = packageNameOf(inside);

	return isDeclared
		? owner === `@types/${name.replace(/^@/, "").replace("/", "__")}`
		: owner !== name;
};

/**
 * One file that the compiler reads by two paths. The same specifier can lead elsewhere from
 * each path, so the result has both.
 */
const merge = (first: Scanned, second: Scanned): Scanned => ({
	...first,
	links: [...first.links, ...second.links],
	specifiers: [...first.specifiers, ...second.specifiers],
	own: {
		names: new Set([...first.own.names, ...second.own.names]),
		isPartial: first.own.isPartial || second.own.isPartial,
		startsElsewhere: first.own.startsElsewhere || second.own.startsElsewhere,
	},
});

/** The specifiers of a module that no project includes. */
const specifiersIn = (text: string): ReadonlyArray<Specifier> =>
	literalsOf(text).flatMap(({ isErased, position, text: specifier }) =>
		position === "static"
			? { text: specifier, paths: undefined, links: [], isDeclared: false, isErased }
			: [],
	);

/** Removing a file also removes what it loads itself. */
const note = (found: ReadonlyMap<string, Set<string>>, from: string, targets: Iterable<string>) => {
	for (const path of targets) if (path !== from) found.get(path)?.add(from);
};

/** Whether a directory is the root or below it. A path could go up from the root without end. */
const isInside = (directory: string) =>
	isWorkspacePath(directory) && !/^\.\.(?:\/|$)/.test(directory);

/**
 * Finds what the workspace modules of these projects load, and what else could lead to the
 * `removable` files: the pending files and drafts.
 *
 * The compiler does not resolve every specifier: it skips `require` in TypeScript files, it
 * can stop at declarations, and it reads only the projects of the release files. A loader
 * can also get a path as an ordinary string. Analysis does not follow such values. It takes
 * every string in the workspace that could lead to a removable file for a reference.
 */
export const makeGraph = (
	workspace: TypeScript.Workspace,
	reader: Reader,
	runtime: RuntimeFiles,
	projects: ReadonlyArray<Project>,
	removable: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const references = yield* makeReferences(workspace, runtime, removable);
		const isListed = new Set(removable);
		/** The first path that analysis could not follow to every file. */
		let unfollowed: string | undefined;

		/**
		 * The files that the compiler shows for a specifier, by each path that can lead to them.
		 * It is `undefined` when the compiler shows nothing about the code that loads.
		 */
		const knownOf = ({ isDeclared, links, paths, text }: Specifier) => {
			const name = workspace.canonical(packageNameOf(text));

			return paths !== undefined &&
				paths.length > 0 &&
				paths.every((path) => isForeignType(path, name, isDeclared))
				? undefined
				: pathsIn(paths)?.concat(links);
		};

		const scan = (project: Project, fileName: string) =>
			Effect.gen(function* () {
				const from = yield* reader.localPathOf(fileName);

				if (from === undefined) return undefined;

				const file = yield* ask(() => project.program.getSourceFile(fileName));

				if (file === undefined) return undefined;

				const { checker, program } = project;
				const source = { path: from, file, project };
				const loads = loadsOf(file);
				const nodes = [...file.imports.filter(isStringLiteralLikeNode), ...loads.dynamic];

				for (const { callee, specifier } of loads.required)
					if ((yield* localOf(reader, source, callee)) === undefined)
						nodes.push(specifier);

				const symbols =
					nodes.length === 0 ? [] : yield* ask(() => checker.getSymbolAtLocation(nodes));
				const specifiers: Array<Specifier> = [];

				for (const [index, node] of nodes.entries()) {
					const declarations = symbols[index]?.declarations;
					const names =
						declarations?.map((handle) => handle.path) ??
						(yield* ask(() =>
							program.getResolvedModuleFromModuleSpecifier(node, fileName),
						).pipe(Effect.map((module) => module && [module.resolvedFileName])));
					const locals = yield* Effect.forEach(names ?? [], (name) =>
						Effect.map(reader.localPathOf(name), (path) => ({
							path: path ?? workspace.canonical(name),
							links: path === undefined ? [] : linksOf(reader, name),
						})),
					);
					specifiers.push({
						text: node.text,
						paths: names && locals.map(({ path }) => path),
						links: locals.flatMap(({ links }) => links),
						isDeclared:
							declarations !== undefined &&
							declarations.length > 0 &&
							declarations.every(({ kind }) => kind === SyntaxKind.ModuleDeclaration),
						isErased: isErasedImport(node),
					});
				}

				const own = yield* boundLoadsOf(reader, source);

				return {
					project,
					file,
					from,
					links: linksOf(reader, fileName),
					specifiers,
					own,
				} satisfies Scanned;
			});

		/** The workspace modules of each project, by canonical path. */
		const scans = new Map<Project, ReadonlyMap<string, Scanned>>();

		for (const project of projects) {
			const names = yield* ask(() => project.program.getSourceFileNames());
			const scanned = new Map<string, Scanned>();

			for (const found of yield* Effect.forEach(names, (name) => scan(project, name), {
				concurrency,
			})) {
				if (found === undefined) continue;

				const id = canonicalPath(workspace, found.from);
				const other = scanned.get(id);
				scanned.set(id, other === undefined ? found : merge(other, found));
			}

			scans.set(project, scanned);
		}

		/** A module as one project sees it, or as another project does when this one skips it. */
		const moduleAt = (project: Project | undefined, path: string) => {
			const id = canonicalPath(workspace, path);
			const first = project === undefined ? undefined : scans.get(project)?.get(id);

			if (first !== undefined) return first;

			for (const scanned of scans.values()) {
				const module = scanned.get(id);

				if (module !== undefined) return module;
			}

			return undefined;
		};

		/** Whether a manifest, and not a `paths` pattern, decides where a name with `#` leads. */
		const isMapped = (
			{ project }: Scanned,
			name: string,
			{ inputs, status }: Pick<Resolved, "inputs" | "status">,
		) =>
			name.startsWith("#") &&
			(status === "found" || (status === "outside" && inputs.length > 0)) &&
			!matchesPaths(project, name);

		/**
		 * The removable files that a specifier loads, and those that it could name when nothing
		 * resolves it.
		 */
		const reachedBy = (origin: Loadable, module: Scanned | undefined, specifier: Specifier) =>
			Effect.gen(function* () {
				const { isDeclared, isErased, text } = specifier;
				const paths = isDeclared ? undefined : specifier.paths;
				const known = isDeclared ? undefined : knownOf(specifier);

				// Most relative paths lead to a file that analysis already knows, and not to a link.
				if (paths === undefined && origin.path === origin.real && isRelative(text)) {
					const target = ReleaseSource.join(ReleaseSource.dirname(origin.path), text);

					if (references.scan?.paths.has(target) === true && !isListed.has(target))
						return { loaded: [], possible: [], next: [] };
				}

				const { files, inputs, status } = yield* runtime.resolve(origin.path, text, known);
				// An import can lead to a file that the search skips, such as one in a hidden
				// directory, or to a known file through a link.
				const next = isErased ? [] : files;
				const direct = yield* Effect.forEach(pathsIn(paths) ?? [], runtime.identify);
				const loaded = [...files.map(({ real }) => real), ...direct].filter((path) =>
					isListed.has(path),
				);

				if (
					(paths !== undefined && (known !== undefined || status !== "unknown")) ||
					isBuiltin(text)
				)
					return { loaded, possible: [], next };

				if (
					module !== undefined &&
					!isRelative(text) &&
					runtime.localOf(text) === undefined &&
					// A `declare module` can hide a name whose target the manifest gives.
					!isMapped(module, text, { inputs, status }) &&
					(isAliasLike(module.project, text) ||
						// Without a config, any name could be an alias.
						(!isDeclared &&
							module.project.configFileName === undefined &&
							status === "unknown"))
				)
					return { loaded, possible: removable, next };

				return {
					loaded,
					possible: status === "unknown" ? references.similarTo(text) : [],
					next,
				};
			});

		/**
		 * The strings that a module gives to its own loader. When analysis cannot read what the
		 * loader gets, that is every string of the module that is a path or that a package maps.
		 */
		const ownNamesOf = (
			path: string,
			{ isPartial, names }: OwnLoads,
			literals: ReadonlyArray<Literal>,
		) =>
			Effect.gen(function* () {
				if (!isPartial) return names;

				const possible = yield* Effect.filter(literals, (literal) =>
					Effect.gen(function* () {
						if (literal.isPart || !couldLoad(literal)) return false;

						if (isRelative(literal.text)) return true;

						const { inputs, status } = yield* runtime.resolve(
							path,
							literal.text,
							undefined,
						);

						// An ordinary word can also be the name of an installed package.
						return (
							status === "found" ||
							status === "absent" ||
							(literal.text.startsWith("#") && inputs.length > 0)
						);
					}),
				);

				return new Set([...names, ...possible.map((literal) => literal.text)]);
			});

		/**
		 * The places that the strings of a file can name. A path starts at the file, at a package
		 * around it, or at the root. A linked file has its own path and its real path.
		 */
		const placesOf = ({ path, real }: Loadable, texts: Iterable<string>) =>
			Effect.gen(function* () {
				const own = new Set([path, real].map(ReleaseSource.dirname));
				const starts = new Set([...own, "."]);

				for (const origin of new Set([path, real]))
					for (const { directory } of yield* runtime.packagesAround(origin))
						starts.add(directory);

				return Array.from(new Set(texts)).flatMap((text) => {
					// The rest of a path starts at the directory that the module computes before it.
					const name = text.includes("${") ? text.slice(text.lastIndexOf("}") + 1) : text;

					if (/[*\n]/.test(name) || !namesFile(name)) return [];

					return spellingsOf(name).flatMap((spelling) => {
						const local = runtime.localOf(spelling);
						// A join on Windows ends in a backslash, after which Node also looks for a file.
						const end = ReleaseSource.join(spelling.replace(/^[\\/]+/, ""));

						return local === undefined
							? Array.from(starts, (start) => ({ text, start, end }))
							: [{ text, start: ".", end: local }];
					});
				});
			});

		type Place = { readonly start: string; readonly end: string };

		/** What a loader finds at a place, also without an extension and in a directory. */
		const loadedAt = ({ end, start }: Place) =>
			runtime.resolve(ReleaseSource.join(start, "_"), `./${end}`, undefined);

		/**
		 * What is at a place and could be unknown to the search of the workspace. That knows
		 * every file that ends like code, unless a link or a hidden directory leads there.
		 */
		const unlistedAt = (place: Place) =>
			Effect.gen(function* () {
				const path = ReleaseSource.join(place.start, place.end);
				const directory = ReleaseSource.dirname(path) || ".";

				// Most strings are not paths, so ask only once for each directory.
				if (
					isAbsolute(path) ||
					path.startsWith("../") ||
					!(yield* runtime.exists(directory))
				)
					return nothing;

				const isFound = yield* runtime.exists(path);
				const real = isFound ? yield* runtime.identify(path) : path;

				if (isFound && (yield* runtime.textOf(path)) !== undefined)
					return isWorkspacePath(real) && isModule(real)
						? { files: [{ path, real }], inputs: [] }
						: nothing;

				return isInHidden(path) ||
					real !== path ||
					(yield* runtime.identify(directory)) !== directory
					? yield* loadedAt(place)
					: nothing;
			});

		/** What a loader finds at a place where it can find JSON. */
		const jsonFilesAt = (place: Place) =>
			Effect.gen(function* () {
				const path = ReleaseSource.join(place.start, place.end);

				return !isAbsolute(path) &&
					!path.startsWith("../") &&
					(yield* runtime.exists(ReleaseSource.dirname(path) || ".")) &&
					((yield* runtime.exists(path)) || (yield* runtime.exists(`${path}.json`)))
					? (yield* loadedAt(place)).files
					: [];
			});

		/**
		 * Collects the directories besides its own where a loader of a module could start. Any
		 * fixed path in a module that uses `createRequire` counts as the start of one, and so
		 * does each file that a name leads to.
		 */
		const makeStarts = (origin: Loadable) => {
			const own = new Set([origin.path, origin.real].map(ReleaseSource.dirname));
			const starts: Array<string> = [];
			const checked = new Set<string>(own);
			const entered = new Set<string>();
			const routes = new Map<string, number>();

			const include = (directory: string): Effect.Effect<void> =>
				Effect.gen(function* () {
					if (checked.has(directory)) return;

					checked.add(directory);

					if (!isInside(directory) || !(yield* runtime.exists(directory))) return;

					const real = yield* runtime.identify(directory);

					if (real !== directory) {
						yield* include(real);
						const count = (routes.get(real) ?? 0) + 1;
						routes.set(real, count);

						// A path can go up from the link and not from its target, so both count. A
						// circular link gives one directory any number of paths.
						if (count > maximumRoutes) {
							unfollowed ??= real;

							return;
						}
					}

					starts.push(directory);
				});

			const includeFiles = (files: Resolved["files"]) =>
				Effect.gen(function* () {
					for (const { path, real } of files) {
						yield* include(ReleaseSource.dirname(path) || ".");
						yield* include(ReleaseSource.dirname(real) || ".");
					}
				});

			return {
				starts,
				includeFiles,
				/** Adds the directory of a path, and that of the file that a directory loads. */
				includePath: (path: string, isDirectory: boolean) =>
					Effect.gen(function* () {
						const directory = isDirectory ? path : ReleaseSource.dirname(path) || ".";
						yield* include(directory);

						if (
							entered.has(path) ||
							!isInside(path) ||
							!(yield* runtime.exists(directory)) ||
							!(yield* runtime.exists(path))
						)
							return;

						entered.add(path);

						if ((yield* runtime.textOf(path)) === undefined)
							yield* includeFiles(
								(yield* runtime.resolve(
									ReleaseSource.join(path, "_"),
									".",
									undefined,
								)).files,
							);
					}),
			};
		};

		const startedAt = new Map<string, Resolved["files"]>();

		const scopes = new Map<string, string>();

		/** The nearest directory above from which the name of a package leads to the same files. */
		const scopeOf = (start: string): Effect.Effect<string> =>
			Effect.gen(function* () {
				const known = scopes.get(start);

				if (known !== undefined) return known;

				const isScope =
					start === "." ||
					(yield* runtime.identify(start)) !== start ||
					(yield* runtime.exists(ReleaseSource.join(start, "package.json"))) ||
					(yield* runtime.exists(ReleaseSource.join(start, "node_modules")));
				const scope = isScope ? start : yield* scopeOf(ReleaseSource.dirname(start) || ".");
				scopes.set(start, scope);

				return scope;
			});

		/** Finds what a name loads from a directory. Modules often share both. */
		const loadedFromStart = (directory: string, name: string) =>
			Effect.gen(function* () {
				const isPath = isRelative(name);
				const start = isPath || isAbsolute(name) ? directory : yield* scopeOf(directory);
				// Different names can give one path. A last slash or dot leads only to a directory.
				const end = isPath && !/[\\?#%]/.test(name) ? ReleaseSource.join(start, name) : "";
				const key =
					end === "" ? `${start}\0${name}` : `${end}\0${/(?:^|\/)\.{0,2}$/.test(name)}`;
				const known = startedAt.get(key);

				if (known !== undefined) return known;

				// Most paths lead nowhere from another directory, which this shows at once.
				const files =
					end === "" || (yield* runtime.exists(ReleaseSource.dirname(end) || "."))
						? (yield* runtime.resolve(ReleaseSource.join(start, "_"), name, undefined))
								.files
						: [];
				startedAt.set(key, files);

				return files;
			});

		const packageHomes = new Map<string, boolean>();

		/** Whether a name can be one of a package, so that looking for its file is worth it. */
		const isPackaged = (directory: string, name: string) =>
			Effect.gen(function* () {
				if (name.startsWith("#")) return true;

				const packageName = packageNameOf(name);

				if (references.isPackage(packageName)) return true;

				const start = yield* scopeOf(directory);
				const key = `${start}\0${packageName}`;
				const known = packageHomes.get(key);

				if (known !== undefined) return known;

				let isFound = false;

				for (let at = start; !isFound; at = ReleaseSource.dirname(at) || ".") {
					isFound = yield* runtime.holdsPackage(
						ReleaseSource.join(at, "node_modules"),
						packageName,
					);

					if (at === ".") break;
				}

				packageHomes.set(key, isFound);

				return isFound;
			});

		/**
		 * The strings that can be a name in a manifest or the name of a package, with the
		 * directories where a command can run: that of the file, of a package around it, or the
		 * root. One name can lead to another file from each.
		 */
		const mappableIn = ({ path, real }: Loadable, texts: Iterable<string>) =>
			Effect.gen(function* () {
				const directories = new Set(["."]);

				for (const origin of new Set([path, real])) {
					directories.add(ReleaseSource.dirname(origin) || ".");

					for (const { directory } of yield* runtime.packagesAround(origin))
						directories.add(directory);
				}

				const found: Array<{ readonly from: string; readonly name: string }> = [];

				for (const name of new Set(texts)) {
					if (
						name.startsWith("#")
							? name.length < 2
							: isRelative(name) ||
								isAbsolute(name) ||
								name.includes("*") ||
								// Only the path in a package can have a space. Node takes any other name.
								/^\.|[\s\\%"<>|]/.test(packageNameOf(name))
					)
						continue;

					for (const from of directories)
						if (yield* isPackaged(from, name)) found.push({ from, name });
				}

				return found;
			});

		/** What a module can lead to through JSON and from other directories. */
		type Reach = {
			/** The JSON files that the module can load. */
			readonly json: ReadonlyArray<string>;
			/** What its strings lead to from the places where its loaders could start. */
			readonly displaced: ReadonlyArray<Loadable>;
		};
		const reaches = new Map<Scanned | string, Reach>();
		/** Like `reaches`, for the search that decides what a release can remove. */
		const wideReaches = new Map<Scanned | string, Reach>();

		/**
		 * The JSON files that a module can load, also through a path in another of them. Any
		 * path in a string counts. A single word counts when it ends in `.json`, when the module
		 * computes the rest of the path, or when analysis cannot read what the loader gets. A
		 * manifest can also lead any name to JSON. With `isWide`, a loader of the module can also
		 * start elsewhere. A copied change cannot use such a module, so only the search needs that.
		 */
		const reachOf = (
			path: string,
			module: Scanned | undefined,
			text: string,
			isWide: boolean,
		) =>
			Effect.gen(function* () {
				const key = module?.from === path ? module : path;
				const cache = isWide ? wideReaches : reaches;
				const cached = cache.get(key);

				if (cached !== undefined) return cached;

				const own = module?.own ?? ownLoadsOf(text);
				const target = yield* runtime.identify(path);
				const origin = { path, real: target };
				const isDisplaced = isWide && namesCreator(text);
				const { includeFiles, includePath, starts } = makeStarts(origin);
				const names = new Set<string>();
				const ends = new Map<
					string,
					{ readonly end: string; readonly isDirectory: boolean }
				>();
				const displaced = new Map<string, Loadable>();
				const found = new Set<string>();
				let searched = 0;

				const add = (files: Resolved["files"]) =>
					Effect.gen(function* () {
						for (const { real } of files) if (isJson(real)) found.add(real);

						if (isDisplaced) yield* includeFiles(files);
					});

				/** Looks for these strings from a place where a loader could start. */
				const searchFrom = (
					start: string,
					strings: Iterable<string>,
					paths: Iterable<{ readonly end: string; readonly isDirectory: boolean }>,
				) =>
					Effect.gen(function* () {
						for (const { end, isDirectory } of paths)
							yield* includePath(ReleaseSource.join(start, end) || ".", isDirectory);

						for (const name of strings) {
							const files = yield* loadedFromStart(start, name);

							for (const file of files) displaced.set(file.path, file);

							yield* add(files);
						}
					});

				/**
				 * JSON can also hold the place where a loader starts, and what it finds can be the
				 * start of another. So each string counts from each start, whichever comes first.
				 */
				const addDisplaced = (literals: ReadonlyArray<Literal>) =>
					Effect.gen(function* () {
						const strings = new Set<string>();
						const paths = new Map<
							string,
							{ readonly end: string; readonly isDirectory: boolean }
						>();

						for (const literal of literals)
							if (couldLoad(literal) && !names.has(literal.text))
								strings.add(literal.text);

						// Only the directory of the path counts, which a last slash also shows.
						const texts = literals.map(({ text: entry }) =>
							/(?:^|[\\/])\.{1,2}$/.test(entry) ? `${entry}/_` : `${entry}_`,
						);

						for (const { end: written, start } of yield* placesOf(origin, texts)) {
							const isDirectory = /(?:^|\/)_$/.test(written);
							const end = isDirectory
								? ReleaseSource.dirname(written)
								: written.replace(/_$/, "");
							yield* includePath(ReleaseSource.join(start, end) || ".", isDirectory);
							const id = `${end}\0${isDirectory}`;

							if (!ends.has(id)) paths.set(id, { end, isDirectory });
						}

						for (const start of starts.slice(0, searched))
							yield* searchFrom(start, strings, paths.values());

						for (const name of strings) names.add(name);

						for (const [id, end] of paths) ends.set(id, end);

						for (; searched < starts.length; searched++)
							yield* searchFrom(starts[searched] ?? ".", names, ends.values());
					});

				const addNamed = (literals: ReadonlyArray<Literal>) =>
					Effect.gen(function* () {
						const paths: Array<string> = [];

						for (const literal of literals) {
							const { isPart, position, text: name } = literal;

							if (position === "static" ? !name.includes("${") : position === "word")
								continue;

							const isPath = own.isPartial || isPart || isPathLike(name);

							if (isPath) paths.push(name);

							if (couldLoad(literal))
								yield* add((yield* runtime.resolve(path, name, undefined)).files);
						}

						for (const place of yield* placesOf(origin, paths))
							yield* add(yield* jsonFilesAt(place));

						if (isDisplaced) yield* addDisplaced(literals);
					});

				for (const specifier of module?.specifiers ?? specifiersIn(text)) {
					const { isErased, text: name } = specifier;

					// The compiler can find declarations or a source where Node loads JSON. A directory
					// can have a name such as `settings.js`.
					if (
						!isErased &&
						!(
							isRelative(name) &&
							hasCodeExtension(name) &&
							(yield* runtime.textOf(
								ReleaseSource.join(ReleaseSource.dirname(path), name),
							)) !== undefined
						)
					)
						yield* add((yield* runtime.resolve(path, name, knownOf(specifier))).files);
				}

				for (const name of own.names)
					yield* add((yield* runtime.resolve(path, name, undefined)).files);

				yield* addNamed(literalsOf(text));

				for (const json of found) {
					const source = (yield* runtime.textOf(json)) ?? "";
					yield* addNamed(literalsInJson(json, source));

					for (const name of pathsInJson(source))
						yield* add((yield* runtime.resolve(path, name, undefined)).files);
				}

				const reach: Reach = { json: [...found], displaced: [...displaced.values()] };
				cache.set(key, reach);

				return reach;
			});

		/** The JSON files that a file can load. `path` can go through a link to `real`. */
		const jsonAt = (project: Project | undefined, { path, real }: Loadable, isWide: boolean) =>
			Effect.gen(function* () {
				if (!isModule(real)) return [];

				const text = (yield* runtime.textOf(real)) ?? "";

				return (yield* reachOf(path, moduleAt(project, real), text, isWide)).json;
			});

		/** The strings of the JSON that a module can load. */
		const literalsFrom = (json: ReadonlyArray<string>) =>
			Effect.map(
				Effect.forEach(json, (path) =>
					Effect.map(runtime.textOf(path), (text = "") => literalsInJson(path, text)),
				),
				(literals) => literals.flat(),
			);

		const limit = yield* HiddenSearchLimit;
		const hidden = makeHiddenFiles(workspace, runtime, limit);
		const loaded = new Map<Scanned | string, ReadonlyArray<Load>>();

		/** Finds what a module loads. `path` can go through a link. */
		const loadsFrom = (project: Project | undefined, path: string) =>
			Effect.gen(function* () {
				const real = yield* runtime.identify(path);
				const module = moduleAt(project, real);
				const key = module === undefined || path !== real ? path : module;
				const known = loaded.get(key);

				if (known !== undefined) return known;

				const text = isModule(real) ? ((yield* runtime.textOf(real)) ?? "") : "";
				const holdsLoader = passesLoader(text);
				const mayLoad = loadsValues(text);
				const own = module?.own ?? ownLoadsOf(text);
				const json = yield* jsonAt(project, { path, real }, false);
				const literals = [...literalsOf(text), ...(yield* literalsFrom(json))];
				const names = yield* ownNamesOf(path, own, literals);
				const loads: Array<Load> = [];

				/** Whether a name that the module loads itself could lead to a missing file. */
				const isUnfound = (
					name: string,
					paths: Specifier["paths"],
					resolved: Omit<Resolved, "files">,
				) => {
					const { status } = resolved;
					const isAlias =
						paths === undefined &&
						(module === undefined
							? hasAliasPrefix(name)
							: !isBuiltin(name) && isAliasLike(module.project, name));

					return (
						status === "absent" ||
						// A project can lead the name to a file, and then the manifest does not decide.
						(resolved.isIncomplete === true &&
							(module === undefined ||
								!resolvesByPaths(
									module.project,
									reader.readableOf,
									name,
									pathsIn(paths) ?? [],
								))) ||
						// A file outside every project often has optional packages.
						(status === "unknown" && (module !== undefined || isAlias)) ||
						// An alias can have the name of an installed package.
						(status === "outside" &&
							module !== undefined &&
							isAlias &&
							!isMapped(module, name, resolved))
					);
				};

				for (const specifier of module?.specifiers ?? specifiersIn(text)) {
					if (specifier.isErased) continue;

					const { paths, text: name } = specifier;
					const resolved = yield* runtime.resolve(path, name, knownOf(specifier));
					loads.push({
						specifier: name,
						files: resolved.files,
						inputs: resolved.inputs,
						isMissing: isUnfound(name, paths, resolved),
						isCertain: true,
					});
				}

				// A longer string in the JSON can hold a path, and so can a key. An edit of any JSON
				// that the module can load can change the module, however the module names it.
				for (const source of json) {
					loads.push({
						specifier: source,
						files: [{ path: source, real: source }],
						inputs: [],
						isMissing: false,
						isCertain: false,
					});

					for (const name of new Set(tokensOf((yield* runtime.textOf(source)) ?? ""))) {
						const resolved =
							isRelative(name) || name.startsWith("#")
								? yield* runtime.resolve(path, name, undefined)
								: { files: [], inputs: [] };
						const concealed = hidden.named(name);

						if (resolved.files.length + concealed.files.length > 0)
							loads.push({
								specifier: name,
								files: [...resolved.files, ...concealed.files],
								inputs: [...resolved.inputs, ...concealed.inputs],
								isMissing: false,
								isCertain: false,
							});
					}
				}

				for (const name of names) {
					const resolved = yield* runtime.resolve(path, name, undefined);
					loads.push({
						specifier: name,
						files: resolved.files,
						inputs: resolved.inputs,
						isMissing: isUnfound(name, undefined, resolved),
						isCertain: true,
					});
				}

				for (const literal of literals) {
					const { position, text: name } = literal;

					const isDirectory = !namesFile(name);

					if (position === "static" || (isDirectory && !isRelative(name))) continue;

					// Only the search knows the files that a loader from another module could get.
					const concealed = hidden.named(name);

					if (concealed.files.length + concealed.inputs.length > 0)
						loads.push({
							specifier: name,
							...concealed,
							isMissing: false,
							isCertain: false,
						});

					if (position === "word" || (isDirectory && !mayLoad)) continue;

					const isPath =
						isRelative(name) ||
						(name.includes("/") && spellingsOf(name).some(hasCodeExtension));

					// A manifest can map a name to a file, also when the name is in a constant.
					if (position !== "call" && !name.includes("/") && !couldLoad(literal)) continue;

					const { files, inputs, status } = yield* runtime.resolve(path, name, undefined);
					const isLoaded = holdsLoader && position === "call";
					// Another module's loader can start where a manifest gives the directory an entry.
					const entries = yield* Effect.forEach(
						isRelative(name) || (position === "call" && name.includes("/"))
							? references.manifests(name)
							: [],
						(manifest) => runtime.resolve(manifest, ".", undefined),
					);

					if (!names.has(name) && (files.length > 0 || (isLoaded && status === "absent")))
						loads.push({
							specifier: name,
							files,
							inputs,
							isMissing:
								// Another loader could start anywhere, and `.` shows no name to look for.
								!isDirectory &&
								files.length === 0 &&
								concealed.files.length === 0 &&
								entries.every((entry) => entry.files.length === 0) &&
								references.candidates(name).length === 0,
							isCertain: isLoaded,
						});

					// The rule of an entry without a file counts too, because a build can add the file.
					for (const entry of entries)
						loads.push({
							specifier: name,
							files: entry.files,
							inputs: entry.inputs,
							isMissing: false,
							isCertain: false,
						});

					// Every directory can have an index, so that name alone shows nothing.
					if (!isPath || (files.length > 0 && /(?:^|\/)index(?:\.\w+)?$/.test(name)))
						continue;

					const others = references
						.candidates(name)
						.filter((other) => !files.some((file) => file.real === other));

					if (others.length > 0)
						loads.push({
							specifier: name,
							files: others.map((other) => ({ path: other, real: other })),
							inputs: [],
							isMissing: false,
							isCertain: false,
						});
				}

				// A path that the module computes can also leave out an extension.
				const computes =
					mayLoad ||
					literals.some(
						({ position, text: name }) => position === "static" && name.includes("${"),
					);

				/**
				 * Whether the module can turn a string such as `/tools/run.cjs` into a path in the
				 * workspace, itself or with code that it imports. Without that, it is only a text.
				 */
				const addsToPaths =
					(module?.specifiers ?? specifiersIn(text)).some(({ isErased }) => !isErased) ||
					buildsStrings(text);

				const strings = fileNamesIn(text, literals);

				const hasPreload =
					preloads(text) || literals.some((literal) => preloads(literal.text));

				// A command finds a name that a manifest maps from the directory where it runs.
				for (const { from, name } of yield* mappableIn({ path, real }, strings)) {
					const { files, inputs } = yield* runtime.resolve(
						ReleaseSource.join(from, "_"),
						name,
						undefined,
					);

					// An ordinary word can also be the name of an installed package.
					if (
						files.length > 0 ||
						(inputs.length > 0 &&
							(hasPreload || name.startsWith("#") || name !== packageNameOf(name)))
					)
						loads.push({
							specifier: name,
							files,
							inputs,
							isMissing: false,
							isCertain: false,
						});
				}

				for (const place of yield* placesOf({ path, real }, strings)) {
					const { text: name } = place;
					// Another module's loader can take any path, but most words are not paths.
					const isPath = computes || isPathLike(name);
					const found = yield* isPath ? loadedAt(place) : unlistedAt(place);
					const files = found.files.filter(
						(file) => isModule(file.real) || isJson(file.real),
					);

					if (files.length > 0)
						loads.push({
							specifier: place.text,
							files,
							inputs: found.inputs,
							isMissing: false,
							// A path from a place that the module computes does not depend on the loader.
							isCertain:
								computes ||
								name.includes("${") ||
								(isPathLike(name) && addsToPaths),
						});
				}

				loaded.set(key, loads);

				return loads;
			});

		/** Adds a module to the evidence. */
		const record = (project: Project | undefined, path: string) =>
			Effect.gen(function* () {
				const module = moduleAt(project, path);

				if (module !== undefined) {
					yield* reader.accept(module.project, module.file);

					return;
				}

				const text = yield* runtime.textOf(path);

				if (text !== undefined) reader.record(path, text);
			});

		/** Whether a module can make a loader with `createRequire` that starts elsewhere. */
		const startsElsewhere = (project: Project | undefined, path: string) =>
			Effect.gen(function* () {
				if (!isModule(path)) return false;

				const own =
					moduleAt(project, path)?.own ?? ownLoadsOf((yield* runtime.textOf(path)) ?? "");

				return own.startsElsewhere;
			});

		/** The removable files that strings in a file could lead to, except the file itself. */
		const mentionedIn = (path: string, json: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const text = yield* runtime.textOf(path);

				if (text === undefined) return [];

				const found = yield* references.mentionedIn(path, text, yield* literalsFrom(json));

				return [...found].filter((other) => other !== path);
			});

		/**
		 * What leads to each removable file, with an entry for every file. The search also finds
		 * the hidden files that `loadsFrom` needs.
		 */
		const leading = yield* Effect.cached(
			Effect.gen(function* () {
				const importers = new Map(removable.map((path) => [path, new Set<string>()]));
				const mentions = new Map(removable.map((path) => [path, new Set<string>()]));

				if (removable.length === 0) return new Map<string, References>();

				const modules = [...scans.values()].flatMap((scanned) => [...scanned.values()]);
				const included = new Set(modules.map(({ from }) => from));

				/** The files to read, by the path that leads to them, which can go through a link. */
				const pending = new Map<string, string>();
				const routes = new Map<string, number>();

				const queue: Array<Loadable> = [];

				// The compiler can know a module by a path through a link.
				for (const path of included)
					queue.push({ path, real: yield* runtime.identify(path) });

				// The compiler can also keep a link that no import shows, such as one in a config.
				for (const { from, links } of modules)
					for (const path of links) queue.push({ path, real: from });

				for (const path of references.scan?.paths ?? [])
					if (!included.has(path)) queue.push({ path, real: path });

				for (const { path, real } of queue) pending.set(path, real);

				const follow = (files: ReadonlyArray<Loadable>) => {
					for (const { path, real } of files) {
						// A module can take paths from the JSON that it imports.
						if (!(isModule(real) || isJson(real)) || pending.has(path)) continue;

						const count = (routes.get(real) ?? 0) + 1;
						routes.set(real, count);

						if (count > maximumRoutes) {
							unfollowed ??= real;
							continue;
						}

						pending.set(path, real);
						queue.push({ path, real });
					}
				};

				/**
				 * Follows the strings of a file to what the search of the workspace does not know: a
				 * module whose name does not end like code, or a link.
				 */
				const followStrings = (file: Loadable, texts: ReadonlyArray<string>) =>
					Effect.gen(function* () {
						const mapped = texts.flatMap((text) => references.mappedPaths(text));

						for (const place of [
							...(yield* placesOf(file, texts)),
							...mapped.map((end) => ({ text: end, start: ".", end })),
						]) {
							const { files } = yield* unlistedAt(place);
							note(
								mentions,
								file.real,
								files.map(({ real }) => real),
							);
							follow(files);
						}

						for (const { from, name } of yield* mappableIn(file, texts)) {
							const files = yield* loadedFromStart(from, name);
							note(
								mentions,
								file.real,
								files.map(({ real }) => real),
							);
							follow(files);
						}
					});

				/** A directory such as `"."` shows only here, because many other strings look like it. */
				const followOwn = (
					{ path, real }: Loadable,
					module: Scanned | undefined,
					text: string,
				) =>
					Effect.gen(function* () {
						const { displaced, json } = yield* reachOf(path, module, text, true);
						const literals = [...literalsOf(text), ...(yield* literalsFrom(json))];
						yield* followStrings({ path, real }, fileNamesIn(text, literals));

						note(
							mentions,
							real,
							displaced.map((file) => file.real),
						);
						follow(displaced);

						for (const name of yield* ownNamesOf(
							path,
							module?.own ?? ownLoadsOf(text),
							literals,
						)) {
							const { files } = yield* runtime.resolve(path, name, undefined);
							note(
								mentions,
								real,
								files.map((file) => file.real),
							);
							follow(files);
						}
					});

				for (const module of modules) {
					for (const specifier of module.specifiers) {
						const {
							loaded: found,
							next,
							possible,
						} = yield* reachedBy(
							{ path: module.from, real: module.from },
							module,
							specifier,
						);
						note(importers, module.from, found);
						note(mentions, module.from, possible);
						follow(next);

						if (found.some((path) => path !== module.from))
							yield* reader.accept(module.project, module.file);
					}

					yield* followOwn(
						{ path: module.from, real: module.from },
						module,
						module.file.text,
					);
				}

				/** The JSON that a module loads, after analysis has read each of its words. */
				const followed = new Set<string>();

				const visit = ({ path, real }: Loadable) =>
					Effect.gen(function* () {
						if (isDeclarationFile(real)) return;

						const text = (yield* runtime.textOf(real)) ?? "";

						const json = yield* jsonAt(undefined, { path, real }, true);
						follow(json.map((found) => ({ path: found, real: found })));

						for (const source of json) {
							if (!followed.has(source)) {
								followed.add(source);
								yield* followStrings(
									{ path: source, real: source },
									tokensOf((yield* runtime.textOf(source)) ?? ""),
								);
							}

							for (const name of pathsInJson((yield* runtime.textOf(source)) ?? "")) {
								const { files } = yield* runtime.resolve(path, name, undefined);
								note(
									mentions,
									real,
									files.map((file) => file.real),
								);
								follow(files);
							}
						}

						if (path === real || !pending.has(real))
							note(mentions, real, yield* mentionedIn(real, json));

						const named = yield* hidden.visit({ path, real }, text);
						note(
							mentions,
							real,
							named.map((file) => file.real),
						);
						follow(named);

						if (!isModule(real)) {
							// Most JSON is data, so a word in a sentence is a name only for a module that
							// loads the file. A whole string and a command count, as in code.
							yield* followStrings(
								{ path, real },
								isPlainJson(real)
									? [
											...fileNamesIn("", literalsInJson(real, text)),
											...tokensOf(text).filter((token) =>
												/[\\/]/.test(token),
											),
										]
									: tokensOf(text),
							);

							return;
						}

						// The loop above has read this module.
						if (path === real && included.has(real)) return;

						const module = moduleAt(undefined, real);
						yield* followOwn({ path, real }, module, text);

						for (const specifier of module?.specifiers ?? specifiersIn(text)) {
							const {
								loaded: found,
								next,
								possible,
							} = yield* reachedBy({ path, real }, module, specifier);
							note(importers, real, found);
							note(mentions, real, possible);
							follow(next);

							if (found.some((other) => other !== real))
								yield* record(undefined, real);
						}
					});
				let visited = 0;

				while (visited < queue.length) {
					// Following a file can add others.
					for (; visited < queue.length; visited++) {
						const file = queue[visited];

						if (file !== undefined) yield* visit(file);
					}

					const results = yield* hidden.search.pipe(
						Effect.catchTag("@deltafold/typescript/ReadFailed", ({ path }) =>
							Effect.sync(() => {
								unfollowed ??= path;

								return [];
							}),
						),
					);

					for (const { files, from } of results) {
						// A manifest or a link can lead to a removable file under any name.
						note(
							mentions,
							from,
							files.map((file) => file.real),
						);
						follow(files);
					}
				}

				return new Map(
					Array.from(importers, ([path, found]): readonly [string, References] => [
						path,
						{
							importers: sorted(found),
							mentions: sorted(mentions.get(path) ?? []).filter(
								(from) => !found.has(from),
							),
						},
					]),
				);
			}),
		);

		return {
			/**
			 * The path that kept analysis from following everything, with the limit of the hidden
			 * search when that stopped there. Call it after `references` and `targetsOf`, which
			 * follow links.
			 */
			unread: (): Unread | undefined => {
				const stopped = hidden.unsearched();
				const unread = references.unread ?? unfollowed;

				if (unread === undefined && stopped !== undefined) return { path: stopped, limit };

				const path = unread ?? runtime.unreadable();

				return path === undefined ? undefined : { path, limit: undefined };
			},

			/** What leads to each removable file. */
			references: leading,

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
					yield* leading;
					const starts = (yield* loadsFrom(project, from)).filter(
						(load) => load.specifier === specifier && load.isCertain,
					);
					const routes = new Map<string, number>();
					const visited = new Set<string>();
					let unknown: Broken | undefined;
					// Follow what certainly loads first, because only that can miss a file.
					let certain: Array<Loadable & { readonly from: string }> = [];
					let possible: typeof certain = [];

					const add = (
						loads: ReadonlyArray<Load>,
						source: string,
						isCertain: boolean,
					) => {
						for (const load of loads) {
							const next = load.files.map((file) => ({ ...file, from: source }));

							if (load.isMissing && isCertain && load.isCertain)
								unknown ??= {
									kind: "unknown",
									specifier: load.specifier,
									from: source,
								};

							if (isCertain && load.isCertain) certain.push(...next);
							else possible.push(...next);
						}
					};

					add(starts, from, true);

					while (certain.length > 0 || possible.length > 0) {
						const isCertain = certain.length > 0;
						const current = isCertain ? certain : possible;

						if (isCertain) certain = [];
						else possible = [];

						for (const { from: source, path, real } of current) {
							if (isRemovable(real))
								return {
									kind: "removable",
									path: real,
									from: source,
								} satisfies Broken;

							if (visited.has(path)) continue;

							visited.add(path);
							const count = (routes.get(real) ?? 0) + 1;
							routes.set(real, count);

							if (count > maximumRoutes) {
								unknown ??= { kind: "unknown", specifier: path, from: source };
								continue;
							}

							yield* record(project, real);

							if (yield* startsElsewhere(project, real))
								unknown ??= { kind: "elsewhere", from: real };

							const [mentioned] = yield* mentionedIn(
								real,
								yield* jsonAt(project, { path, real }, false),
							);

							if (mentioned !== undefined)
								return {
									kind: "removable",
									path: mentioned,
									from: real,
								} satisfies Broken;

							add(yield* loadsFrom(project, path), real, isCertain);
						}
					}

					return unknown;
				}),

			/**
			 * Where each string of these files leads. A new file, link, or manifest can change
			 * that without an edit to any of them.
			 */
			targetsOf: (paths: Iterable<string>) =>
				Effect.gen(function* () {
					yield* leading;
					const targets = new Map<string, Map<string, Target>>();
					const compiled = new Set<string>();

					for (const path of paths) if (isModule(path)) targets.set(path, new Map());

					const add = (path: string, specifier: string, target: string, rule?: string) =>
						targets.get(path)?.set(JSON.stringify([specifier, target, rule]), {
							specifier,
							target,
							...(rule === undefined ? {} : { rule }),
						});
					const pending = new Set(targets.keys());
					const routes = new Map<string, number>();

					for (const path of pending) {
						const real = targets.has(path) ? path : yield* runtime.identify(path);
						const count = (routes.get(real) ?? 0) + 1;
						routes.set(real, count);

						if (!targets.has(real)) continue;

						if (count > maximumRoutes) {
							unfollowed ??= real;
							continue;
						}

						const modules = [...scans].flatMap(([project, scanned]) => {
							const module = scanned.get(canonicalPath(workspace, real));

							return module === undefined ? [] : [{ project, module }];
						});

						for (const { module, project } of modules) {
							compiled.add(real);

							for (const link of module.links) pending.add(link);

							yield* reader.accept(project, module.file);

							for (const { paths: resolved = [], text } of module.specifiers) {
								for (const target of resolved) {
									add(real, text, target);

									if (!isWorkspacePath(target)) continue;

									// A manifest decides whether a module is a public entry.
									for (const { directory } of yield* runtime.packagesAround(
										target,
									))
										add(
											real,
											text,
											ReleaseSource.join(directory, "package.json"),
										);
								}
							}
						}

						for (const project of modules.length === 0
							? [undefined]
							: modules.map((module) => module.project)) {
							for (const { files, inputs, isMissing, specifier } of yield* loadsFrom(
								project,
								path,
							)) {
								for (const file of files) {
									add(real, specifier, file.real);

									if (file.path !== file.real) pending.add(file.path);
								}

								for (const { path: manifest, rule } of inputs)
									add(real, specifier, yield* runtime.identify(manifest), rule);

								// The module stands for the file that is missing.
								if (isMissing) add(real, specifier, real);
							}
						}
					}

					return new Map(
						Array.from(targets, ([path, found]) => [
							path,
							{ isCompiled: compiled.has(path), targets: [...found.values()] },
						]),
					);
				}),
		};
	});

export type Graph = Effect.Success<ReturnType<typeof makeGraph>>;
