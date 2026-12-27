import { Array as Arr, Effect, Order, PlatformError, Predicate } from "effect";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import { spellingsOf } from "./mentions.ts";
import type { ModuleMap } from "./module-map.ts";
import {
	isBlocked,
	mainOf,
	mapsWhole,
	packageNameOf,
	readModuleMap,
	rulesOf,
	ruleTextOf,
	selectedTargetsOf,
	sourcesFor,
	targetsOf,
} from "./module-map.ts";
import { isAsset } from "./references.ts";
import { isAbsolute, isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";
import { anyCase, canonicalPath, patternOf } from "./workspace-scan.ts";

/** A file that can load. A module behind a link can load relative to either path. */
export type Loadable = {
	/** The path that led to the file, which can go through a link. */
	readonly path: string;
	readonly real: string;
};

type Input = { readonly path: string; readonly rule: string };

/** What a specifier leads to at run time. */
export type Resolved = {
	readonly files: ReadonlyArray<Loadable>;
	/** The manifest entries that decide which of the files loads. */
	readonly inputs: ReadonlyArray<Input>;
	/**
	 * `outside` is an installed package or a module of Node. `absent` is a workspace file that
	 * analysis cannot find, such as one that a build creates. `unknown` could be anything.
	 */
	readonly status: "found" | "outside" | "absent" | "unknown";
	/**
	 * Whether a manifest blocks the name, or gives it a target that is missing and has no
	 * source either.
	 */
	readonly isIncomplete?: boolean;
	/** Whether a manifest has a rule for the name with its query, so no other rule applies. */
	readonly isMapped?: boolean;
	/** Whether it can also load a file that is not in the workspace. */
	readonly isMixed?: boolean;
};

type Located = {
	readonly files: ReadonlyArray<string>;
	readonly inputs: ReadonlyArray<Input>;
};

type Package = {
	readonly directory: string;
	readonly manifest: ModuleMap;
	/** The text of the manifest. */
	readonly text: string;
};

const extensions = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json"];

// The compiler resolves these only when a project has the types of Node.
const builtins: ReadonlySet<string> = new Set(
	(
		"assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram " +
		"diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector " +
		"inspector/promises module net os path path/posix path/win32 perf_hooks process punycode " +
		"querystring readline readline/promises repl stream stream/consumers stream/promises stream/web " +
		"string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 vm wasi " +
		"worker_threads zlib"
	).split(" "),
);

export const isBuiltin = (specifier: string) =>
	specifier.startsWith("node:") || builtins.has(specifier);

const nothing = { files: [], inputs: [], isIncomplete: false, isMapped: false } as const;

/** Whether a real path is in the workspace, and not in an installed package. */
export const isWorkspacePath = (path: string) =>
	!/^(?:\/|[A-Za-z]:)/.test(path) && !path.split("/").includes("node_modules");

const inputsOf = ({ directory, manifest }: Package, specifier: string): ReadonlyArray<Input> => {
	// An exact key wins over a pattern, whatever their order.
	const rules = Arr.sort(
		rulesOf(manifest, specifier).map(({ isLoose, key, value }) =>
			JSON.stringify([isLoose ? "main" : "map", key, value]),
		),
		Order.String,
	);

	return rules.length === 0
		? []
		: [{ path: ReleaseSource.join(directory, "package.json"), rule: JSON.stringify(rules) }];
};

/** The codes for a path that cannot lead to a file, because of its form or its directory. */
const absentCodes: ReadonlySet<unknown> = new Set([
	"EINVAL",
	"EISDIR",
	"ENAMETOOLONG",
	"ENOENT",
	"ENOTDIR",
]);

const isNotFound = ({ cause }: TypeScript.ReadFailed) =>
	cause instanceof PlatformError.PlatformError && cause.reason._tag === "NotFound";

/** Whether a read failed because there is no such file, and not because of the file. */
const isAbsent = (failure: TypeScript.ReadFailed) =>
	isNotFound(failure) ||
	(failure.cause instanceof PlatformError.PlatformError &&
		Predicate.hasProperty(failure.cause.cause, "code") &&
		absentCodes.has(failure.cause.cause.code));

/** The sources that a compiled path can stand for. */
const sourcesOf = (path: string) => {
	const [, stem, format, jsx] = /^(.*)\.([cm]?)js(x?)$/i.exec(path) ?? [];

	if (stem === undefined) return [];

	return format === "" && jsx === ""
		? [`${stem}.ts`, `${stem}.tsx`]
		: [`${stem}.${format}ts${jsx}`];
};

/** The compiled files that a declaration file describes. */
const compiledOf = (path: string) => {
	const [, stem, format] = /^(.*)\.d\.([cm]?)ts$/.exec(path) ?? [];

	if (stem === undefined) return [];

	return format === "" ? [`${stem}.js`, `${stem}.jsx`] : [`${stem}.${format}js`];
};

/**
 * Finds the files that load at run time. The compiler can stop at declarations, and it does
 * not resolve every `require`. When several files could load, it gives all of them.
 */
export const makeRuntimeFiles = (
	workspace: TypeScript.Workspace,
	removable: ReadonlyArray<string>,
	/** Whether a package can load relative to its link in `node_modules`. */
	preservesLinks: boolean,
) => {
	const texts = new Map<string, string | undefined>();
	const reals = new Map<string, string | undefined>();
	/** Paths that lead to nothing, so nothing can be in them either. */
	const absent = new Set<string>();
	const spellings = new Map(
		removable.map((path) => [workspace.canonical(workspace.absolute(path)), path]),
	);
	const located = new Map<string, Located>();
	/** The first path that exists or could exist, and that analysis cannot read. */
	let unreadable: string | undefined;

	/** Most paths are guesses, so a missing file is normal. Any other failure hides code. */
	const orUndefined = <A>(
		path: string,
		read: Effect.Effect<A, TypeScript.ReadFailed>,
		hidesCode: Effect.Effect<boolean> = Effect.succeed(true),
	) =>
		read.pipe(
			Effect.catchTag("@deltafold/typescript/ReadFailed", (failure) =>
				Effect.gen(function* () {
					// No file has this character in its name, but a string can.
					if (!isAbsent(failure) && !path.includes("\0") && (yield* hidesCode))
						unreadable ??= path;

					return undefined;
				}),
			),
		);

	/**
	 * Whether the directory of a path is missing. A failed look costs more than a found file,
	 * and most guesses share a directory.
	 */
	const isInMissing = (path: string): Effect.Effect<boolean> =>
		Effect.gen(function* () {
			const directory = ReleaseSource.dirname(path);

			// A server is not a directory, although its shares can have files.
			if (directory === "" || directory === path || directory.startsWith("//")) return false;

			yield* realPath(directory);

			return absent.has(directory);
		});

	const textOf = (path: string) =>
		Effect.gen(function* () {
			if (texts.has(path)) return texts.get(path);

			const text =
				path.startsWith("../") || absent.has(path) || (yield* isInMissing(path))
					? undefined
					: yield* orUndefined(
							path,
							workspace.read(path),
							Effect.map(
								realPath(path),
								// A link can give an asset the name of a manifest.
								(real) => real === undefined || !isAsset(path) || !isAsset(real),
							),
						);
			texts.set(path, text);

			return text;
		});

	const ignoresCase = workspace.canonical("A") !== "A";
	const inside = `${workspace.canonical(workspace.absolute("."))}/`.replace(/\/+$/, "/");

	/** The path from the root for an absolute path or a URL of a file in the workspace. */
	const localOf = (specifier: string) => {
		if (!isAbsolute(specifier)) return undefined;

		const path = ReleaseSource.join(
			specifier
				.replace(/^file:(?:\/\/localhost(?=\/))?/i, "")
				.replace(/[\\/]+/g, "/")
				.replace(/^\/(?=[A-Za-z]:)/, ""),
		);

		return `${workspace.canonical(path)}/`.startsWith(inside)
			? path.slice(inside.length) || "."
			: undefined;
	};

	/**
	 * The path as the disk spells its last name. When the disk ignores case, an import of
	 * `a.d.ts` can lead to the source file `a.D.ts`.
	 */
	const spelledOnDisk = (path: string) =>
		Effect.gen(function* () {
			const name = path.slice(path.lastIndexOf("/") + 1);

			if (!ignoresCase || !isWorkspacePath(path) || !/\.d\.[cm]?ts$/i.test(name)) return path;

			const pattern = `${patternOf(path.slice(0, -name.length), false)}${patternOf(name.toLowerCase(), true)}`;
			const found =
				(yield* orUndefined(path, workspace.match([pattern], { complete: true }))) ?? [];

			return (
				found.find(
					(other) => canonicalPath(workspace, other) === canonicalPath(workspace, path),
				) ?? path
			);
		});

	/**
	 * Follows links. A listed removable file keeps its spelling when the disk ignores case. It
	 * gives `undefined` when the target is uncertain.
	 */
	const realPath = (path: string): Effect.Effect<string | undefined> =>
		Effect.gen(function* () {
			if (reals.has(path)) return reals.get(path);

			if (yield* isInMissing(path)) absent.add(path);

			const found = absent.has(path)
				? undefined
				: yield* orUndefined(
						path,
						workspace.realPath(path).pipe(
							Effect.tapError((failure) =>
								Effect.sync(() => {
									if (isNotFound(failure)) absent.add(path);
								}),
							),
						),
					);
			const real =
				found === undefined
					? undefined
					: (spellings.get(workspace.canonical(workspace.absolute(found))) ??
						(yield* spelledOnDisk(found)));
			reals.set(path, real);

			return real;
		});

	/** The file that a path leads to. A link out of the workspace is read where it is. */
	const identify = (path: string) =>
		Effect.map(realPath(path), (real) =>
			real === undefined || /^(?:\/|[A-Za-z]:)/.test(real) ? path : real,
		);

	/** Whether a path leads to a declaration file, which does not load. */
	const isDeclaration = (path: string) =>
		isDeclarationFile(path)
			? Effect.map(identify(path), isDeclarationFile)
			: Effect.succeed(false);

	const packageAt = (directory: string) =>
		Effect.gen(function* () {
			const text = yield* textOf(ReleaseSource.join(directory, "package.json"));
			const manifest =
				text === undefined ? undefined : readModuleMap(withoutByteOrderMark(text));

			return text === undefined || manifest === undefined
				? []
				: [{ directory, manifest, text } satisfies Package];
		});

	/** The packages around a file, from the nearest one to the root. */
	const packagesAround = (path: string) =>
		Effect.gen(function* () {
			const found: Array<Package> = [];
			let directory = path;

			do {
				directory = ReleaseSource.dirname(directory);
				found.push(...(yield* packageAt(directory)));
			} while (ReleaseSource.dirname(directory) !== directory);

			return found;
		});

	const exists = (path: string) => Effect.map(realPath(path), (real) => real !== undefined);

	/** Whether a directory of packages has anything that the name of a package leads to. */
	const holdsPackage = (home: string, name: string) =>
		Effect.gen(function* () {
			const path = ReleaseSource.join(home, name);

			return (
				(yield* exists(ReleaseSource.dirname(path))) &&
				((yield* exists(path)) ||
					// Node also takes a file beside the packages.
					(yield* exists(`${path}.js`)) ||
					(yield* exists(`${path}.json`)))
			);
		});

	const existing = (paths: ReadonlyArray<string>) =>
		Effect.filter(paths, (path) => Effect.map(textOf(path), (text) => text !== undefined));

	/** The file that has exactly this path, or its source. */
	const locateExact = (path: string) =>
		Effect.gen(function* () {
			if (yield* isDeclaration(path)) return [];

			const files = yield* existing([path]);

			return files.length > 0 ? files : yield* existing(sourcesOf(path));
		});

	/** The files beside a path and in it that Node tries when it adds an extension or an index. */
	const locateAround = (path: string, isDirectory: boolean) =>
		existing(
			extensions.flatMap((extension) => [
				...(isDirectory ? [] : [`${path}.${extension}`]),
				ReleaseSource.join(path, `index.${extension}`),
			]),
		);

	/**
	 * The files that a `main` can name. Node takes a file with exactly this path, and only without
	 * one it adds an extension or takes an index. It reads no other manifest, also when `main`
	 * leads to a directory that has one.
	 */
	const locateMain = (directory: string, main: string) =>
		Effect.gen(function* () {
			const path = ReleaseSource.join(directory, main);

			if ((yield* textOf(path)) !== undefined) return yield* locateExact(path);

			return [...(yield* locateExact(path)), ...(yield* locateAround(path, false))];
		});

	/** The files that a path without a certain extension can name. */
	const locate = (
		path: string,
		/** Whether the specifier ends as a directory does, as `./dist/` and `.` do. */
		isDirectory = false,
	): Effect.Effect<Located> =>
		Effect.gen(function* () {
			// A directory can also have a name such as `plugin.d.ts`.
			if ((yield* isDeclaration(path)) && (yield* textOf(path)) !== undefined)
				return { files: [], inputs: [] };

			const key = isDirectory ? `${path}/` : path;
			const known = located.get(key);

			if (known !== undefined) return known;

			// Many strings name a directory that does not exist, so ask only once for it.
			if (!(yield* exists(ReleaseSource.dirname(path)))) return { files: [], inputs: [] };

			let files = isDirectory ? [] : yield* locateExact(path);
			let inputs: Located["inputs"] = [];

			// A source can have the name of a directory such as `file.js`, which Node loads.
			if (!files.includes(path)) {
				const [directory] = yield* packageAt(path);
				const main = mainOf(directory?.manifest.main);
				files = [
					...files,
					...(main === undefined ? [] : yield* locateMain(path, main)),
					...(yield* locateAround(path, isDirectory)),
				];
				inputs =
					directory === undefined
						? []
						: [
								{
									path: ReleaseSource.join(path, "package.json"),
									rule: JSON.stringify({ main }),
								},
							];
			}

			const found = { files, inputs };
			located.set(key, found);

			return found;
		});

	return Effect.gen(function* () {
		const homes = new Map<string, Package>();

		for (const path of removable)
			for (const found of yield* packagesAround(path)) homes.set(found.directory, found);

		/** Every package of the workspace, or `undefined` when the search fails. */
		const workspacePackages = yield* Effect.cached(
			Effect.gen(function* () {
				const paths = yield* workspace
					.match([`**/${anyCase("package.json")}`])
					.pipe(Effect.orElseSucceed((): ReadonlyArray<string> | undefined => undefined));

				if (paths === undefined) return undefined;

				const found = new Map(homes);

				for (const path of paths)
					for (const entry of yield* packageAt(ReleaseSource.dirname(path)))
						found.set(entry.directory, entry);

				return [...found.values()];
			}),
		);

		/**
		 * What Node finds for a specifier in the nearest `node_modules`: a package, or files
		 * without a manifest.
		 */
		const installedAt = (from: string, specifier: string) =>
			Effect.gen(function* () {
				let directory = from;

				do {
					directory = ReleaseSource.dirname(directory);
					const home = ReleaseSource.join(directory, "node_modules");

					if (!(yield* exists(home))) continue;

					const path = ReleaseSource.join(home, packageNameOf(specifier));
					const text = yield* textOf(ReleaseSource.join(path, "package.json"));

					if (text !== undefined) return { directory: path, text };

					// Most words are not packages, so look for the files only beside something.
					if (!(yield* holdsPackage(home, packageNameOf(specifier)))) continue;

					const { files } = yield* locate(ReleaseSource.join(home, specifier));

					if (files.length > 0) return { files };
				} while (ReleaseSource.dirname(directory) !== directory);

				return undefined;
			});

		/** Whether a path is in the workspace, or would be if it existed. */
		const isInWorkspace = (path: string): Effect.Effect<boolean> =>
			Effect.flatMap(realPath(path), (real) =>
				real === undefined
					? isInWorkspace(ReleaseSource.dirname(path))
					: Effect.succeed(isWorkspacePath(real)),
			);

		/** The files that one target of a manifest gives a specifier. */
		const locateTarget = (
			{ directory, manifest }: Package,
			specifier: string,
			{ isLoose, path }: { readonly isLoose: boolean; readonly path: string },
		) =>
			Effect.gen(function* () {
				const target = ReleaseSource.join(directory, path);

				if (!isLoose) return { files: yield* locateExact(target), inputs: [] };

				if (specifier !== packageNameOf(specifier)) return yield* locate(target);

				const main = mainOf(manifest.main);
				const files = main === undefined ? [] : yield* locateMain(directory, main);

				// Node takes the index of a package when its `main` leads nowhere.
				return files.includes(target)
					? { files, inputs: [] }
					: yield* locate(directory, true);
			});

		/**
		 * Whether a manifest blocks a name, gives it nothing that loads, or gives it a workspace
		 * file that is missing. Node selects one target without a look at the others, so only a
		 * source can stand for it. Analysis does not check the files of an installed package.
		 */
		const missesFile = (owner: Package, specifier: string) =>
			Effect.gen(function* () {
				const { directory, manifest } = owner;

				if (isBlocked(manifest, specifier)) return true;

				const missing: Array<string> = [];
				const present = new Set<string>();
				// The name is another package's, unless this one has an entry or lacks one for it.
				let loadsNothing =
					rulesOf(manifest, specifier).length > 0 ||
					(manifest.name === packageNameOf(specifier) &&
						Predicate.isNotNullish(manifest.exports));

				for (const forms of selectedTargetsOf(manifest, specifier)) {
					const [first] = forms;

					if (first === undefined) continue;

					// Only `imports` can lead to another package.
					const isExternal = specifier.startsWith("#") && !isRelative(first.path);

					if (
						!isExternal &&
						!first.isLoose &&
						(yield* isDeclaration(ReleaseSource.join(directory, first.path)))
					)
						continue;

					loadsNothing = false;

					if (isExternal) continue;

					const files = (yield* Effect.forEach(forms, (form) =>
						locateTarget(owner, specifier, form),
					)).flatMap((found) => found.files);

					if (files.length > 0) present.add(first.path);
					else if (yield* isInWorkspace(ReleaseSource.join(directory, first.path)))
						missing.push(first.path);
				}

				return (
					loadsNothing ||
					missing.some(
						(path) =>
							!sourcesFor(manifest, specifier, path).some((source) =>
								present.has(source),
							),
					)
				);
			});

		/** The files that the manifest of a package gives a specifier. */
		const readPackage = (owner: Package, specifier: string) =>
			Effect.gen(function* () {
				const files: Array<string> = [];
				const inputs: Array<Input> = [];

				for (const target of targetsOf(owner.manifest, specifier)) {
					const found = yield* locateTarget(owner, specifier, target);
					files.push(...found.files);
					inputs.push(...found.inputs);
				}

				return { files, inputs, isIncomplete: yield* missesFile(owner, specifier) };
			});

		/**
		 * Finds the workspace files of a package. A link can put the package, its manifest, or
		 * some of its files in the workspace, so the real path of each file decides.
		 */
		const resolvePackage = (from: string, specifier: string) =>
			Effect.gen(function* () {
				if (isBuiltin(specifier)) return { ...nothing, status: "outside" } as const;

				const name = packageNameOf(specifier);
				const installed = yield* installedAt(from, specifier);
				const files: Array<string> = [];
				const inputs: Array<Input> = [];
				let isIncomplete = false;
				let isMapped = false;
				let owners: ReadonlyArray<Package>;
				let status: Resolved["status"] = "absent";

				const read = (owner: Package) =>
					Effect.map(readPackage(owner, specifier), (found) => {
						inputs.push(...found.inputs);
						isIncomplete ||= found.isIncomplete;
						isMapped ||= mapsWhole(owner.manifest, specifier);

						return found.files;
					});

				if (installed === undefined) {
					const all = yield* workspacePackages;
					owners = (all ?? []).filter(({ manifest }) => manifest.name === name);

					if (owners.length === 0)
						return {
							...nothing,
							status: all === undefined ? "absent" : "unknown",
						} as const;
				} else {
					let loaded: ReadonlyArray<string>;
					owners = [];

					if (installed.files === undefined) {
						const { directory, text } = installed;
						const path = ReleaseSource.join(directory, "package.json");
						const real = yield* realPath(directory);

						// Cleanup must not depend on a link that cannot be followed.
						if (real === undefined || (yield* realPath(path)) === undefined)
							return { ...nothing, status: "unknown" } as const;

						const found = readModuleMap(withoutByteOrderMark(text));

						if (found === undefined) return { ...nothing, status: "outside" } as const;

						// A dependency can have another name than its package.
						const manifest = { ...found, name };
						inputs.push({ path, rule: ruleTextOf(manifest, specifier) });
						loaded = [
							// Without `exports`, `require` takes a file beside the directory first.
							...(Predicate.isNullish(manifest.exports) && specifier === name
								? yield* existing(
										extensions.map((extension) => `${directory}.${extension}`),
									)
								: []),
							...(yield* read({ directory, manifest, text })),
						];

						// An installed copy of a workspace package loads the same modules.
						if (!isWorkspacePath(real))
							owners = ((yield* workspacePackages) ?? []).filter(
								(other) => other.text === text,
							);

						if (!isWorkspacePath(real) && owners.length === 0) status = "outside";
					} else loaded = installed.files;

					for (const path of loaded) {
						const real = yield* identify(path);

						if (!isWorkspacePath(real)) {
							if (owners.length === 0) status = "outside";
						} else files.push(real, ...(preservesLinks ? [path] : []));
					}
				}

				for (const owner of owners) {
					const own = { ...owner, manifest: { ...owner.manifest, name } };
					inputs.push(...inputsOf(own, specifier));
					files.push(...(yield* read(own)));
				}

				return {
					files,
					inputs,
					status: files.length > 0 ? "found" : status,
					isIncomplete,
					isMapped,
				} as const;
			});

		/** Finds the files that a specifier can load exactly as it is written. */
		const resolveExact = (
			from: string,
			specifier: string,
			resolved: ReadonlyArray<string> | undefined,
			visited: ReadonlySet<string> = new Set(),
		): Effect.Effect<Resolved> =>
			Effect.gen(function* () {
				const known = resolved ?? [];
				const names = known.flatMap(compiledOf);
				const files = new Set(known.filter((path) => !isDeclarationFile(path)));
				const inputs: Array<Input> = [];
				// A linked module can load relative to its own path or to the real one.
				const origins = yield* Effect.forEach(
					new Set([from, yield* identify(from)]),
					(origin) =>
						Effect.map(packagesAround(origin), (around) => ({ around, origin })),
				);
				const fixed = localOf(specifier);
				const isPath = fixed !== undefined || isRelative(specifier);
				// After a backslash, Node on Windows also looks for a file.
				const isDirectory = isPath && /(?:^|\/)\.{0,2}$/.test(specifier);
				let status: Resolved["status"] = "absent";
				let isIncomplete = false;
				let isMapped = false;

				if (resolved?.length === 0) status = "outside";
				else if (resolved === undefined && !isPath) status = "unknown";

				if (fixed !== undefined) names.push(fixed);
				else if (isPath) {
					// The compiler can prefer a source or an index to the file that Node loads.
					for (const [index, { origin }] of origins.entries()) {
						const name = ReleaseSource.join(ReleaseSource.dirname(origin), specifier);
						names.push(name);

						// Node starts at the real path, so a file beside only the link does not help.
						if (index > 0 && (yield* locate(name, isDirectory)).files.length === 0)
							isIncomplete = true;
					}
				} else {
					// A name with `#` is private to the package around the module.
					const packages = specifier.startsWith("#")
						? origins.flatMap(({ around }) => around.slice(0, 1))
						: [
								...homes.values(),
								...origins.flatMap(({ around }) => around),
								...(yield* Effect.forEach(known, packagesAround)).flat(),
							];
					const next = new Set(visited).add(specifier);
					isMapped = packages.some(({ manifest }) => mapsWhole(manifest, specifier));

					// Node starts at the real path, so a private name beside only the link does not help.
					if (specifier.startsWith("#") && origins.length > 1) {
						const [own, real] = origins.map(({ around: [nearest] }) =>
							nearest === undefined
								? false
								: rulesOf(nearest.manifest, specifier).length > 0,
						);
						isIncomplete ||= own === true && real === false;
					}

					for (const owner of packages) {
						const { directory, manifest } = owner;
						const selected = new Set(
							selectedTargetsOf(manifest, specifier).flatMap((forms) =>
								forms.map(({ path }) => path),
							),
						);
						inputs.push(...inputsOf(owner, specifier));

						if (specifier.startsWith("#"))
							isIncomplete ||= yield* missesFile(owner, specifier);

						for (const { isLoose, isRequired, path: target } of targetsOf(
							manifest,
							specifier,
						)) {
							// Node takes one rule, so a target of another one can be missing.
							const isSelected = selected.has(target);

							// Only `imports` can lead to another package.
							if (!specifier.startsWith("#") || isRelative(target)) {
								const path = ReleaseSource.join(directory, target);

								if (isLoose) names.push(path);
								else for (const file of yield* locateExact(path)) files.add(file);

								if (
									resolved === undefined &&
									(isSelected || !specifier.startsWith("#"))
								)
									status = "absent";
							} else if (target.startsWith("#")) {
								// Node does not lead a private name to another one.
								isIncomplete ||= isSelected;
							} else if (!next.has(target)) {
								// Node looks for it from the manifest and not from the module.
								const found = yield* resolveExact(
									ReleaseSource.join(directory, "package.json"),
									target,
									undefined,
									next,
								);
								inputs.push(...found.inputs);
								const isMissing =
									isSelected &&
									(found.isIncomplete === true ||
										found.status === "absent" ||
										found.status === "unknown");
								isIncomplete ||= isMissing;
								isMapped ||=
									isMissing &&
									(isRequired ||
										found.isMapped === true ||
										found.status === "unknown");

								for (const { path } of found.files) files.add(path);

								if (isSelected && resolved === undefined && status !== "absent")
									({ status } = found);
							}
						}
					}

					/** Whether the link of a module leads to a package that its real path does not. */
					let isBesideLink = false;

					for (const { around, origin } of specifier.startsWith("#") ? [] : origins) {
						const [nearest] = around;

						// A package with `exports` loads itself, also when a copy is installed.
						if (
							nearest?.manifest.name === packageNameOf(specifier) &&
							Predicate.isNotNullish(nearest.manifest.exports)
						) {
							isIncomplete ||= yield* missesFile(nearest, specifier);
							isBesideLink = true;

							continue;
						}

						const isInstalled =
							origins.length > 1 &&
							!isBuiltin(specifier) &&
							(yield* installedAt(origin, specifier)) !== undefined;

						if (isBesideLink && !isInstalled) isIncomplete = true;

						isBesideLink ||= isInstalled;

						// An installed package can have an alias or other code than its types.
						if (
							known.length > 0 &&
							(yield* installedAt(origin, specifier)) === undefined
						) {
							for (const owner of packages)
								isIncomplete ||= yield* missesFile(owner, specifier);

							continue;
						}

						const found = yield* resolvePackage(origin, specifier);
						inputs.push(...found.inputs);
						isIncomplete ||= found.isIncomplete;
						isMapped ||= found.isMapped;

						// The compiler can give the path of a link instead of its target.
						if (
							known.length === 0 &&
							(resolved === undefined || found.status !== "unknown")
						)
							({ status } = found);

						for (const file of found.files) files.add(file);
					}
				}

				for (const name of names) {
					const found = yield* locate(name, isDirectory);
					inputs.push(...found.inputs);

					for (const file of found.files) files.add(file);
				}

				const targets = yield* Effect.forEach(files, (path) =>
					Effect.map(identify(path), (real) => ({
						// Two spellings of one file are not a link.
						path:
							canonicalPath(workspace, path) === canonicalPath(workspace, real)
								? real
								: path,
						real,
					})),
				);
				const local = targets.filter(({ real }) => isWorkspacePath(real));

				if (local.length > 0) status = "found";
				else if (targets.length > 0) status = "outside";

				return {
					files: local,
					inputs,
					status,
					isIncomplete,
					isMapped,
					isMixed: local.length < targets.length,
				};
			});

		/**
		 * Finds the files that a specifier in `from` can load. `resolved` holds the files that
		 * the compiler found in the workspace. It is `undefined` when the compiler found nothing.
		 */
		const resolve = (
			from: string,
			specifier: string,
			resolved: ReadonlyArray<string> | undefined,
		) =>
			Effect.gen(function* () {
				const exact = yield* resolveExact(from, specifier, resolved);
				const others = yield* Effect.forEach(spellingsOf(specifier).slice(1), (spelling) =>
					resolveExact(from, spelling, undefined),
				);
				// Each rule that applies is evidence, also when it leads out of the workspace.
				const inputs = [exact, ...others].flatMap((found) => found.inputs);
				// The compiler can find only a declaration such as `declare module "*?raw"`. And a
				// bundler can load another file than Node, because it drops the query first.
				const used = others.filter(
					({ status }) =>
						status === "found" ||
						(status === "outside" &&
							exact.status !== "found" &&
							(resolved === undefined ||
								exact.status === "absent" ||
								exact.isMapped !== true)),
				);
				const isIncomplete = exact.isIncomplete === true;

				if (used.length === 0)
					return {
						...exact,
						inputs,
						isIncomplete:
							isIncomplete ||
							(["absent", "unknown"].includes(exact.status) &&
								others.some((found) => found.isIncomplete === true)),
					};

				const all = [exact, ...used];

				return {
					files: all.flatMap((found) => found.files),
					inputs,
					status: all.some(({ status }) => status === "found") ? "found" : "outside",
					isIncomplete:
						// Node takes a rule for the whole name first, also when its file is missing.
						(isIncomplete && exact.isMapped === true) ||
						used.some((found) => found.isIncomplete === true),
					isMixed: all.some((found) => found.isMixed === true),
				} satisfies Resolved;
			});

		return {
			unreadable: () => unreadable,
			exists,
			holdsPackage,
			localOf,
			textOf,
			identify,
			resolve,
			packagesAround,
		};
	});
};

/** Finds the files that load for the projects of one snapshot. */
export const openRuntimeFiles = (
	workspace: TypeScript.Workspace,
	projects: ReadonlyArray<Project>,
	removable: ReadonlyArray<string>,
) =>
	makeRuntimeFiles(
		workspace,
		removable,
		projects.some(({ program }) => program.getCompilerOptions().preserveSymlinks === true),
	);

export type RuntimeFiles = Effect.Success<ReturnType<typeof makeRuntimeFiles>>;
