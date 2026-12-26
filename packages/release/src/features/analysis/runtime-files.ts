import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { ModuleMap } from "./module-map.ts";
import { readModuleMap, targetsOf } from "./module-map.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";

/** What a specifier leads to at run time. */
type Resolved = {
	readonly files: ReadonlyArray<string>;
	/**
	 * `outside` is an installed package or a module of Node. `absent` is a workspace file that
	 * analysis cannot find, such as one that a build creates. `unknown` could be anything.
	 */
	readonly status: "found" | "outside" | "absent" | "unknown";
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

const packageNameOf = (specifier: string) =>
	/^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? specifier;

/** The paths that manifests give a specifier, under every condition. */
const mapped = (packages: ReadonlyArray<Package>, specifier: string) =>
	packages.flatMap(({ directory, manifest }) =>
		targetsOf(manifest, specifier).map((target) => ReleaseSource.join(directory, target)),
	);

/** The sources that a compiled path can stand for. */
const sourcesOf = (path: string) => {
	const [, stem, format, jsx] = /^(.*)\.([cm]?)js(x?)$/.exec(path) ?? [];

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
) => {
	const texts = new Map<string, string | undefined>();
	const located = new Map<string, ReadonlyArray<string>>();

	const textOf = (path: string) =>
		Effect.gen(function* () {
			if (texts.has(path)) return texts.get(path);

			const text = path.startsWith("../")
				? undefined
				: yield* workspace
						.read(path)
						.pipe(Effect.orElseSucceed((): string | undefined => undefined));
			texts.set(path, text);

			return text;
		});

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

	const existing = (paths: ReadonlyArray<string>) =>
		Effect.filter(paths, (path) => Effect.map(textOf(path), (text) => text !== undefined));

	/** The files that a path without a certain extension can name. */
	const locate = (
		path: string,
		visited: ReadonlySet<string> = new Set(),
	): Effect.Effect<ReadonlyArray<string>> =>
		Effect.gen(function* () {
			// A manifest can point back to its own directory.
			if (isDeclarationFile(path) || visited.has(path)) return [];

			const known = located.get(path);

			if (known !== undefined) return known;

			let found = yield* existing([path]);

			if (found.length === 0) found = yield* existing(sourcesOf(path));

			if (found.length === 0) {
				const [directory] = yield* packageAt(path);
				const main = directory?.manifest.main;
				found = [
					...(typeof main === "string"
						? yield* locate(ReleaseSource.join(path, main), new Set(visited).add(path))
						: []),
					...(yield* existing(
						extensions.flatMap((extension) => [
							`${path}.${extension}`,
							ReleaseSource.join(path, `index.${extension}`),
						]),
					)),
				];
			}

			located.set(path, found);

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
					.match(["**/package.json"])
					.pipe(Effect.orElseSucceed((): ReadonlyArray<string> | undefined => undefined));

				if (paths === undefined) return undefined;

				const found = new Map(homes);

				for (const path of paths)
					for (const entry of yield* packageAt(ReleaseSource.dirname(path)))
						found.set(entry.directory, entry);

				return [...found.values()];
			}),
		);

		/** The manifest text of the package that Node finds in `node_modules`. */
		const installedManifest = (from: string, name: string) =>
			Effect.gen(function* () {
				let directory = from;

				do {
					directory = ReleaseSource.dirname(directory);
					const text = yield* textOf(
						ReleaseSource.join(directory, "node_modules", name, "package.json"),
					);

					if (text !== undefined) return text;
				} while (ReleaseSource.dirname(directory) !== directory);

				return undefined;
			});

		/** Finds a package that the compiler did not resolve. */
		const resolvePackage = (from: string, specifier: string) =>
			Effect.gen(function* () {
				if (isBuiltin(specifier))
					return { files: [], status: "outside" } satisfies Resolved;

				const all = yield* workspacePackages;

				if (all === undefined) return { files: [], status: "absent" } satisfies Resolved;

				const name = packageNameOf(specifier);
				const installed = yield* installedManifest(from, name);
				// A link to a workspace package has the same manifest, also under another name.
				const owners = all.filter(({ manifest, text }) =>
					installed === undefined ? manifest.name === name : text === installed,
				);

				if (owners.length === 0)
					return {
						files: [],
						status: installed === undefined ? "unknown" : "outside",
					} satisfies Resolved;

				const paths = mapped(
					owners.map((owner) => ({ ...owner, manifest: { ...owner.manifest, name } })),
					specifier,
				);
				const files = (yield* Effect.forEach(paths, (path) => locate(path))).flat();

				return { files, status: files.length > 0 ? "found" : "absent" } satisfies Resolved;
			});

		/**
		 * Finds the files that a specifier in `from` can load. `resolved` holds the files that
		 * the compiler found in the workspace. It is `undefined` when the compiler found nothing.
		 */
		const resolve = (
			from: string,
			specifier: string,
			resolved: ReadonlyArray<string> | undefined,
			visited: ReadonlySet<string> = new Set(),
		): Effect.Effect<Resolved> =>
			Effect.gen(function* () {
				const known = resolved ?? [];
				const sources = known.filter((path) => !isDeclarationFile(path));
				const names = known.flatMap(compiledOf);
				const files = new Set(sources);
				let status: Resolved["status"] = "absent";

				if (resolved?.length === 0) status = "outside";
				else if (resolved === undefined && !isRelative(specifier)) status = "unknown";

				if (isRelative(specifier)) {
					// The compiler can prefer a source or an index to the file that Node loads.
					names.push(ReleaseSource.join(ReleaseSource.dirname(from), specifier));
				} else {
					// A name with `#` is private to the package around the module.
					const packages = specifier.startsWith("#")
						? (yield* packagesAround(from)).slice(0, 1)
						: [
								...homes.values(),
								...(yield* Effect.forEach([from, ...known], packagesAround)).flat(),
							];
					const next = new Set(visited).add(specifier);

					for (const { directory, manifest } of packages) {
						for (const target of targetsOf(manifest, specifier)) {
							// Only `imports` can lead to another package.
							if (!specifier.startsWith("#") || isRelative(target)) {
								names.push(ReleaseSource.join(directory, target));

								if (resolved === undefined) status = "absent";
							} else if (!next.has(target)) {
								const found = yield* resolve(from, target, undefined, next);

								for (const file of found.files) files.add(file);

								if (resolved === undefined && status !== "absent")
									({ status } = found);
							}
						}
					}

					if (resolved === undefined && !specifier.startsWith("#")) {
						const found = yield* resolvePackage(from, specifier);
						({ status } = found);

						for (const file of found.files) files.add(file);
					}
				}

				for (const name of names) for (const file of yield* locate(name)) files.add(file);

				return { files: [...files], status: files.size > 0 ? "found" : status };
			});

		/** Finds the files that a string names, when it is not certain to be a specifier. */
		const resolveMention = (from: string, text: string) =>
			Effect.gen(function* () {
				if (!isRelative(text) && !text.startsWith("#")) {
					const all = yield* workspacePackages;
					const name = packageNameOf(text);

					if (all?.some(({ manifest }) => manifest.name === name) !== true) return [];
				}

				return (yield* resolve(from, text, undefined)).files;
			});

		return {
			textOf,
			resolve,
			resolveMention,
			packagesAround,
			mapped: (specifier: string) => mapped([...homes.values()], specifier),
		};
	});
};
