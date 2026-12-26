import { Array as Arr, Effect, Order, PlatformError, Predicate } from "effect";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import { spellingsOf } from "./mentions.ts";
import type { ModuleMap } from "./module-map.ts";
import {
	isBlocked,
	packageNameOf,
	readModuleMap,
	rulesOf,
	ruleTextOf,
	selectedTargetsOf,
	sourcesFor,
	targetsOf,
} from "./module-map.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";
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

const nothing = { files: [], inputs: [], isIncomplete: false } as const;

/** Whether a real path is in the workspace, and not in an installed package. */
const isWorkspacePath = (path: string) =>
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

/** Whether a read failed because there is no such file, and not because of the file. */
const isAbsent = ({ cause }: TypeScript.ReadFailed) =>
	cause instanceof PlatformError.PlatformError &&
	(cause.reason._tag === "NotFound" ||
		(Predicate.hasProperty(cause.cause, "code") && absentCodes.has(cause.cause.code)));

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
	const spellings = new Map(
		removable.map((path) => [workspace.canonical(workspace.absolute(path)), path]),
	);
	const located = new Map<string, Located>();
	/** The first path that exists or could exist, and that analysis cannot read. */
	let unreadable: string | undefined;

	/** Most paths are guesses, so a missing file is normal. Any other failure hides code. */
	const orUndefined = <A>(path: string, read: Effect.Effect<A, TypeScript.ReadFailed>) =>
		read.pipe(
			Effect.catchTag("@deltafold/typescript/ReadFailed", (failure) =>
				Effect.sync((): A | undefined => {
					if (!isAbsent(failure)) unreadable ??= path;

					return undefined;
				}),
			),
		);

	const textOf = (path: string) =>
		Effect.gen(function* () {
			if (texts.has(path)) return texts.get(path);

			const text = path.startsWith("../")
				? undefined
				: yield* orUndefined(path, workspace.read(path));
			texts.set(path, text);

			return text;
		});

	const ignoresCase = workspace.canonical("A") !== "A";

	/**
	 * The path as the disk spells its last name. When the disk ignores case, an import of
	 * `a.d.ts` can lead to the source file `a.D.ts`.
	 */
	const spelledOnDisk = (path: string) =>
		Effect.gen(function* () {
			const name = path.slice(path.lastIndexOf("/") + 1);

			if (!ignoresCase || !isWorkspacePath(path) || !/\.d\.[cm]?ts$/i.test(name)) return path;

			const pattern = `${patternOf(path.slice(0, -name.length), false)}${patternOf(name.toLowerCase(), true)}`;
			const found = (yield* orUndefined(path, workspace.match([pattern]))) ?? [];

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
	const realPath = (path: string) =>
		Effect.gen(function* () {
			if (reals.has(path)) return reals.get(path);

			const found = yield* orUndefined(path, workspace.realPath(path));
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

	const existing = (paths: ReadonlyArray<string>) =>
		Effect.filter(paths, (path) => Effect.map(textOf(path), (text) => text !== undefined));

	/** The file that has exactly this path, or its source. */
	const locateExact = (path: string) =>
		Effect.gen(function* () {
			if (yield* isDeclaration(path)) return [];

			const files = yield* existing([path]);

			return files.length > 0 ? files : yield* existing(sourcesOf(path));
		});

	/** The files that a path without a certain extension can name. */
	const locate = (
		path: string,
		visited: ReadonlySet<string> = new Set(),
		/** Whether the specifier ends as a directory does, as `./dist/` and `.` do. */
		isDirectory = false,
	): Effect.Effect<Located> =>
		Effect.gen(function* () {
			// A manifest can point back to its own directory.
			if (visited.has(path)) return { files: [], inputs: [] };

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
				const main = directory?.manifest.main;
				const entry =
					typeof main === "string"
						? yield* locate(ReleaseSource.join(path, main), new Set(visited).add(path))
						: undefined;
				files = [
					...files,
					...(entry?.files ?? []),
					...(yield* existing(
						extensions.flatMap((extension) => [
							...(isDirectory ? [] : [`${path}.${extension}`]),
							ReleaseSource.join(path, `index.${extension}`),
						]),
					)),
				];
				inputs = [
					...(directory === undefined
						? []
						: [
								{
									path: ReleaseSource.join(path, "package.json"),
									rule: JSON.stringify({ main }),
								},
							]),
					...(entry?.inputs ?? []),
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

		/** The manifest of the package that Node finds in `node_modules`. */
		const installedManifest = (from: string, name: string) =>
			Effect.gen(function* () {
				let directory = from;

				do {
					directory = ReleaseSource.dirname(directory);
					const path = ReleaseSource.join(
						directory,
						"node_modules",
						name,
						"package.json",
					);
					const text = yield* textOf(path);

					if (text !== undefined) return { path, real: yield* realPath(path), text };
				} while (ReleaseSource.dirname(directory) !== directory);

				return undefined;
			});

		/** The workspace packages that a name stands for, or `undefined` if that is uncertain. */
		const ownersOf = (from: string, name: string) =>
			Effect.gen(function* () {
				const installed = yield* installedManifest(from, name);

				if (installed !== undefined) {
					// Cleanup must not depend on a link that cannot be followed.
					if (installed.real === undefined) return undefined;

					if (isWorkspacePath(installed.real)) {
						const paths = preservesLinks
							? [installed.path, installed.real]
							: [installed.real];

						return (yield* Effect.forEach(new Set(paths), (path) =>
							packageAt(ReleaseSource.dirname(path)),
						)).flat();
					}
				}

				const all = (yield* workspacePackages) ?? [];

				// An installed copy of a workspace package loads the same modules.
				if (installed !== undefined)
					return all.filter(({ text }) => text === installed.text);

				const named = all.filter(({ manifest }) => manifest.name === name);

				return named.length === 0 ? undefined : named;
			});

		/**
		 * Whether the conditions of a name include a file that is missing. Node selects one
		 * target without a look at the others, so only a source can stand for it.
		 */
		const missesFile = ({ directory, manifest }: Package, specifier: string) =>
			Effect.gen(function* () {
				if (isBlocked(manifest, specifier)) return true;

				const missing: Array<string> = [];
				const present = new Set<string>();

				for (const forms of selectedTargetsOf(manifest, specifier)) {
					const [first] = forms;

					// Only `imports` can lead to another package.
					if (
						first === undefined ||
						(specifier.startsWith("#") && !isRelative(first.path)) ||
						(yield* isDeclaration(ReleaseSource.join(directory, first.path)))
					)
						continue;

					const files = (yield* Effect.forEach(forms, ({ isLoose, path }) => {
						const target = ReleaseSource.join(directory, path);

						return isLoose
							? Effect.map(locate(target), (found) => found.files)
							: locateExact(target);
					})).flat();

					if (files.length === 0) missing.push(first.path);
					else present.add(first.path);
				}

				return missing.some(
					(path) =>
						!sourcesFor(manifest, specifier, path).some((source) =>
							present.has(source),
						),
				);
			});

		/**
		 * The entry of an installed package, whose files analysis does not read. Without an entry
		 * for the specifier, Node does not load it.
		 */
		const readInstalled = (from: string, specifier: string) =>
			Effect.gen(function* () {
				const name = packageNameOf(specifier);
				const installed = yield* installedManifest(from, name);
				const found =
					installed === undefined
						? undefined
						: readModuleMap(withoutByteOrderMark(installed.text));

				if (installed === undefined || found === undefined)
					return { ...nothing, status: "outside" } as const;

				const manifest = { ...found, name };

				return {
					files: [],
					inputs: [{ path: installed.path, rule: ruleTextOf(manifest, specifier) }],
					status: "outside",
					isIncomplete:
						Predicate.isNotNullish(manifest.exports) &&
						selectedTargetsOf(manifest, specifier).length === 0,
				} as const;
			});

		/** Finds the workspace files of a package, which can be a link. */
		const resolvePackage = (from: string, specifier: string) =>
			Effect.gen(function* () {
				if (isBuiltin(specifier)) return { ...nothing, status: "outside" } as const;

				const name = packageNameOf(specifier);
				const owners = yield* ownersOf(from, name);

				if (owners === undefined)
					return {
						...nothing,
						status: (yield* workspacePackages) === undefined ? "absent" : "unknown",
					} as const;

				if (owners.length === 0) return yield* readInstalled(from, specifier);

				const files: Array<string> = [];
				const inputs: Array<Input> = [];
				let isIncomplete = false;

				for (const owner of owners) {
					const manifest = { ...owner.manifest, name };
					isIncomplete ||= yield* missesFile({ ...owner, manifest }, specifier);
					inputs.push(...inputsOf({ ...owner, manifest }, specifier));

					for (const { isLoose, path } of targetsOf(manifest, specifier)) {
						const target = ReleaseSource.join(owner.directory, path);
						const found = isLoose
							? yield* locate(target)
							: { files: yield* locateExact(target), inputs: [] };
						files.push(...found.files);
						inputs.push(...found.inputs);
					}
				}

				return {
					files,
					inputs,
					status: files.length > 0 ? "found" : "absent",
					isIncomplete,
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
				const origins = [...new Set([from, yield* identify(from)])];
				let status: Resolved["status"] = "absent";
				let isIncomplete = false;

				if (resolved?.length === 0) status = "outside";
				else if (resolved === undefined && !isRelative(specifier)) status = "unknown";

				if (isRelative(specifier)) {
					// The compiler can prefer a source or an index to the file that Node loads.
					for (const origin of origins)
						names.push(ReleaseSource.join(ReleaseSource.dirname(origin), specifier));
				} else {
					// A name with `#` is private to the package around the module.
					const packages = specifier.startsWith("#")
						? (yield* Effect.forEach(origins, packagesAround)).flatMap((around) =>
								around.slice(0, 1),
							)
						: [
								...homes.values(),
								...(yield* Effect.forEach(
									[...origins, ...known],
									packagesAround,
								)).flat(),
							];
					const next = new Set(visited).add(specifier);

					for (const owner of packages) {
						const { directory, manifest } = owner;
						inputs.push(...inputsOf(owner, specifier));

						if (specifier.startsWith("#"))
							isIncomplete ||= yield* missesFile(owner, specifier);

						for (const { isLoose, path: target } of targetsOf(manifest, specifier)) {
							// Only `imports` can lead to another package.
							if (!specifier.startsWith("#") || isRelative(target)) {
								const path = ReleaseSource.join(directory, target);

								if (isLoose) names.push(path);
								else for (const file of yield* locateExact(path)) files.add(file);

								if (resolved === undefined) status = "absent";
							} else if (!next.has(target)) {
								// Node looks for it from the manifest and not from the module.
								const found = yield* resolveExact(
									ReleaseSource.join(directory, "package.json"),
									target,
									undefined,
									next,
								);
								inputs.push(...found.inputs);
								isIncomplete ||=
									found.isIncomplete === true ||
									found.status === "absent" ||
									found.status === "unknown";

								for (const { path } of found.files) files.add(path);

								if (resolved === undefined && status !== "absent")
									({ status } = found);
							}
						}
					}

					for (const origin of specifier.startsWith("#") ? [] : origins) {
						// An installed package can have an alias or other code than its types.
						if (
							known.length > 0 &&
							(yield* installedManifest(origin, packageNameOf(specifier))) ===
								undefined
						) {
							for (const owner of packages)
								isIncomplete ||= yield* missesFile(owner, specifier);

							continue;
						}

						const found = yield* resolvePackage(origin, specifier);
						inputs.push(...found.inputs);
						isIncomplete ||= found.isIncomplete;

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
					const found = yield* locate(
						name,
						new Set(),
						isRelative(specifier) && /(?:^|[\\/])\.{0,2}$/.test(specifier),
					);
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

				return { files: local, inputs, status, isIncomplete };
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

				if (exact.status === "found" && resolved === undefined) return exact;

				for (const spelling of spellingsOf(specifier).slice(1)) {
					const found = yield* resolveExact(from, spelling, undefined);

					// The compiler can find only a declaration such as `declare module "*?raw"`.
					if (resolved !== undefined && found.status === "found")
						return {
							files: [...exact.files, ...found.files],
							inputs: [...exact.inputs, ...found.inputs],
							status: "found",
						} satisfies Resolved;

					if (resolved === undefined && ["found", "outside"].includes(found.status))
						return found;
				}

				return exact;
			});

		return {
			unreadable: () => unreadable,
			exists,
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
