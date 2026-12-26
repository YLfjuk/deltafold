import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { ModuleMap } from "./module-map.ts";
import { readModuleMap, targetsOf } from "./module-map.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";

type Package = { readonly directory: string; readonly manifest: ModuleMap };

const extensions = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json"];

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

	/** The packages around a file, from the nearest one to the root. */
	const packagesAround = (path: string) =>
		Effect.gen(function* () {
			const found: Array<Package> = [];
			let directory = path;

			do {
				directory = ReleaseSource.dirname(directory);
				const text = yield* textOf(ReleaseSource.join(directory, "package.json"));
				const manifest =
					text === undefined ? undefined : readModuleMap(withoutByteOrderMark(text));

				if (manifest !== undefined) found.push({ directory, manifest });
			} while (ReleaseSource.dirname(directory) !== directory);

			return found;
		});

	const existing = (paths: ReadonlyArray<string>) =>
		Effect.filter(paths, (path) => Effect.map(textOf(path), (text) => text !== undefined));

	/** The files that a path without a certain extension can name. */
	const locate = (path: string): Effect.Effect<ReadonlyArray<string>> =>
		Effect.gen(function* () {
			if (isDeclarationFile(path)) return [];

			const known = located.get(path);

			if (known !== undefined) return known;

			// A manifest can point back to its own directory.
			located.set(path, []);
			let found: ReadonlyArray<string> = [];

			for (const candidates of [
				[path],
				sourcesOf(path),
				extensions.flatMap((extension) => [
					`${path}.${extension}`,
					ReleaseSource.join(path, `index.${extension}`),
				]),
			]) {
				found = yield* existing(candidates);

				if (found.length > 0) break;
			}

			const text =
				found.length > 0
					? undefined
					: yield* textOf(ReleaseSource.join(path, "package.json"));
			const main = text === undefined ? undefined : readModuleMap(text)?.main;

			if (typeof main === "string") found = yield* locate(ReleaseSource.join(path, main));

			located.set(path, found);

			return found;
		});

	/** The paths that manifests give a specifier, under every condition. */
	const mapped = (
		packages: ReadonlyArray<Package>,
		specifier: string,
		visited: ReadonlySet<string> = new Set(),
	): ReadonlyArray<string> => {
		if (visited.has(specifier)) return [];

		const next = new Set(visited).add(specifier);

		return packages.flatMap(({ directory, manifest }) =>
			targetsOf(manifest, specifier).flatMap((target) =>
				// Only `imports` can lead to another package.
				specifier.startsWith("#") && !isRelative(target)
					? mapped(packages, target, next)
					: ReleaseSource.join(directory, target),
			),
		);
	};

	return Effect.gen(function* () {
		const homes = new Map<string, Package>();

		for (const path of removable)
			for (const found of yield* packagesAround(path)) homes.set(found.directory, found);

		/**
		 * The files that a specifier in `from` can load. `resolved` holds the files that the
		 * compiler found in the workspace.
		 */
		const filesOf = (from: string, specifier: string, resolved: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				const sources = resolved.filter((path) => !isDeclarationFile(path));
				const names = resolved.flatMap(compiledOf);

				if (isRelative(specifier)) {
					// A compiled file can exist beside the source that the compiler prefers.
					if (sources.length === 0 || /\.[cm]?jsx?$/.test(specifier))
						names.push(ReleaseSource.join(ReleaseSource.dirname(from), specifier));
				} else {
					const packages = new Map(homes);

					for (const path of [from, ...resolved])
						for (const found of yield* packagesAround(path))
							packages.set(found.directory, found);

					names.push(...mapped([...packages.values()], specifier));
				}

				return [...new Set([...sources, ...(yield* Effect.forEach(names, locate)).flat()])];
			});

		return {
			textOf,
			filesOf,
			packagesAround,
			mapped: (specifier: string) => mapped([...homes.values()], specifier),
		};
	});
};
