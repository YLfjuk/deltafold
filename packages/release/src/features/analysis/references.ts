import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Literal } from "./mentions.ts";
import {
	captureOf,
	couldLoad,
	couldName,
	endsLike,
	isPackageManifest,
	literalsInJson,
	literalsOf,
	loadsValues,
	manifestNames,
	nameOf,
	namesFile,
	spellingsOf,
	tailOf,
	tokensOf,
} from "./mentions.ts";
import { mappingsOf, packageNameOf, readModuleMap } from "./module-map.ts";
import type { RuntimeFiles } from "./runtime-files.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";
import type { WorkspaceScan } from "./workspace-scan.ts";
import { canonicalPath, isPlainJson, scanWorkspace } from "./workspace-scan.ts";

const concurrency = 8;
const extensionPattern = /\.[cm]?[jt]sx?$/i;

/** Whether a path ends like code. A directory can have the name of a declaration file. */
export const hasCodeExtension = (path: string) => extensionPattern.test(path);

/** Formats that are not JavaScript. Their text can have an example of an import. */
const dataPattern =
	/\.(?:json[5c]?|map|css|s[ac]ss|less|styl|html?|xml|svg|md|markdown|ya?ml|toml|png|jpe?g|gif|webp|avif|ico|bmp|pdf|woff2?|ttf|otf|eot|mp[34]|webm|wav|ogg|zip|t?gz|wasm|node)$/i;

/**
 * Whether a file that something leads to can hold code. Node also runs a file without an
 * extension, or with one that it does not know, such as `bin/run`.
 */
export const isModule = (path: string) => !dataPattern.test(path) && !isDeclarationFile(path);

/** Whether a file can hold neither code nor a path that a loader takes. */
export const isAsset = (path: string) => dataPattern.test(path) && !/\.json[5c]?$/i.test(path);

/** A command can put quotes and escapes inside a name, and a name can have a quote. */
const withoutQuotes = (text: string) => text.replace(/\\\r?\n|[\\"']/g, "");

const isIndexName = (text: string) => /^(?:\.{0,2}[\\/]+)*(?:\.{1,2}|index(?:\.\w+)?)?$/.test(text);

/**
 * Finds the strings that could lead to a removable file: a pending file or a draft. It does
 * not follow what a program does with a string. A path from any directory still ends with
 * the same names, so the text of the workspace shows every fixed path that leads there.
 */
export const makeReferences = (
	workspace: TypeScript.Workspace,
	runtime: RuntimeFiles,
	removable: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const files = removable.map((path) => nameOf(path, canonicalPath(workspace, path)));
		const names = [
			...new Set(
				files.flatMap(({ forms }) =>
					forms.map((form) => form.slice(form.lastIndexOf("/") + 1)),
				),
			),
		];
		const hasIndex = files.some(({ forms }) => forms.length > 1);
		const listed = new Set(removable);
		let scan: WorkspaceScan | undefined;
		/** The path that kept analysis from reading the whole workspace. */
		let unread: string | undefined;
		/** The removable files that a specifier leads to through a manifest. */
		const aliases = new Map<string, Set<string>>();
		/** The names with a wildcard that manifests lead to a path from the root or to a name. */
		const wildcards: Array<{
			readonly name: string;
			readonly target: string;
			readonly directory: string | undefined;
		}> = [];
		const packageNames = new Set<string>();
		const addAlias = (alias: string, path: string) =>
			aliases.set(alias, (aliases.get(alias) ?? new Set()).add(path));

		if (removable.length > 0) {
			const found = yield* scanWorkspace(workspace).pipe(
				Effect.catchTag("@deltafold/typescript/ReadFailed", ({ path }) =>
					Effect.succeed(path),
				),
			);

			if (typeof found === "string") unread = found;
			else {
				scan = found;
				const texts = yield* Effect.forEach(
					found.paths,
					(path) => Effect.map(runtime.textOf(path), (text) => ({ path, text })),
					{ concurrency },
				);
				unread = texts.find(({ text }) => text === undefined)?.path;

				for (const { path, text } of texts) {
					const manifest =
						text !== undefined && isPackageManifest(path)
							? readModuleMap(withoutByteOrderMark(text))
							: undefined;

					if (typeof manifest?.name === "string") packageNames.add(manifest.name);

					for (const { specifier, target } of manifest === undefined
						? []
						: mappingsOf(manifest)) {
						const absolute = canonicalPath(
							workspace,
							ReleaseSource.join(ReleaseSource.dirname(path), target),
						);

						if (specifier.includes("*") && target.includes("*")) {
							const subpath = specifier.slice(packageNameOf(specifier).length);
							// Only a private name can lead to the name of a package.
							const directory =
								specifier.startsWith("#") && !isRelative(target)
									? undefined
									: ReleaseSource.dirname(path);
							wildcards.push({ name: specifier, target, directory });

							// An install can give the package another name.
							if (subpath !== "" && !specifier.startsWith("#"))
								wildcards.push({ name: subpath, target, directory });
						}

						for (const file of files) {
							const captured = captureOf(absolute, file);

							if (captured === undefined) continue;

							// Without an extension in the target, the specifier has it.
							for (const part of extensionPattern.test(target)
								? [captured]
								: [captured, `${captured}.${file.extension}`]) {
								const name = workspace
									.canonical(specifier)
									.replace("*", () => part);
								const subpath = name.slice(packageNameOf(name).length);
								addAlias(name, file.path);

								// An install can give the package another name.
								if (subpath !== "") addAlias(subpath, file.path);
							}
						}
					}
				}
			}
		}

		const plainNames = [...names, ...aliases.keys()].map(withoutQuotes);

		/** How a private name starts that a manifest leads to another name. */
		const forwards = wildcards.flatMap(({ directory, name }) =>
			directory === undefined
				? workspace.canonical(withoutQuotes(name.slice(0, name.indexOf("*"))))
				: [],
		);

		/** Most files mention no name of a removable file, so they need no closer look. */
		const isRelevant = (text: string) => {
			// Folding a path also changes each backslash, so first remove those.
			const plain = workspace.canonical(withoutQuotes(text));

			return (
				// A URL and a string can escape any character of a name.
				/%[\da-f]{2}|\\[ux\d]/i.test(text) ||
				plainNames.some((name) => plain.includes(name)) ||
				forwards.some((name) => plain.includes(name)) ||
				(hasIndex && /["'`]\.{1,2}\/?["'`]/.test(text))
			);
		};

		/** The removable files that a string outside an import could lead to from any directory. */
		const namedBy = (literal: Literal, mayLoad: boolean) => {
			const { position, text } = literal;
			const spellings = spellingsOf(text).map(workspace.canonical);

			// Every directory can have an index, so its name alone needs a loader beside it.
			if (!mayLoad && isIndexName(text)) return [];

			return files.filter((file) => {
				if (spellings.some((spelling) => couldName({ ...literal, text: spelling }, file)))
					return true;

				// A link can give a directory another name, but then no known file fits the path.
				return (
					(position === "call" || isRelative(text)) &&
					spellings.some((spelling) => extensionPattern.test(spelling)) &&
					(mayLoad || !text.includes("/index.")) &&
					spellings.some((spelling) => endsLike(spelling, file)) &&
					spellings.every((spelling) => scan?.endingWith(spelling).length === 0)
				);
			});
		};

		/** What a name leads to through the wildcards of manifests. */
		const leadsTo = (name: string) =>
			[name, name.slice(packageNameOf(name).length)].flatMap((spelling) =>
				wildcards.flatMap(({ directory, name: pattern, target }) => {
					const [start = "", end = ""] = pattern.split("*");

					if (
						spelling.length <= start.length + end.length ||
						!spelling.startsWith(start) ||
						!spelling.endsWith(end)
					)
						return [];

					// Like Node, put the whole name into the target before a query is dropped.
					const part = spelling.slice(start.length, spelling.length - end.length);

					return spellingsOf(target.replaceAll("*", () => part)).map((found) => ({
						directory,
						found,
					}));
				}),
			);

		/**
		 * The names that a string stands for, and the paths from the root that it leads to through
		 * a wildcard of a manifest. Other entries of a manifest name the whole path.
		 */
		const mappedBy = (text: string) => {
			// A string with a wildcard is a pattern, such as a key of the manifest itself.
			const stands = new Set(text.includes("*") ? [] : spellingsOf(text));
			const paths = new Set<string>();

			// A private name can lead to the name of a package, but not to another private name.
			// So a name that this adds leads only to paths.
			for (const name of stands)
				for (const { directory, found } of leadsTo(name))
					if (directory !== undefined) paths.add(ReleaseSource.join(directory, found));
					else if (!found.startsWith("#")) stands.add(found);

			return { names: [...stands], paths: [...paths] };
		};

		/** The removable files that a string leads to through a manifest. */
		const aliasedBy = (text: string) => {
			const { names: mapped, paths } = mappedBy(text);
			const known = mapped.length > 0 ? mapped : spellingsOf(text);

			return [
				...known
					.map(workspace.canonical)
					.flatMap((name) => [name, name.slice(packageNameOf(name).length)])
					.flatMap((name) => [...(aliases.get(name) ?? [])]),
				...paths.flatMap((path) => {
					const absolute = canonicalPath(workspace, path);

					return files.flatMap((file) =>
						captureOf(absolute, file) === undefined ? [] : file.path,
					);
				}),
			];
		};

		return {
			unread,
			scan,

			/**
			 * The removable files that a code file or a manifest names outside its imports. `data`
			 * holds the strings of the JSON that the file loads.
			 */
			mentionedIn: (path: string, text: string, data: ReadonlyArray<Literal>) =>
				Effect.gen(function* () {
					const found = new Set<string>();
					const mayLoad = loadsValues(text);
					const isNamed = isRelevant(text);

					if (!isModule(path)) {
						for (const file of text.includes("*") || isNamed ? files : [])
							if (
								manifestNames(
									text,
									path,
									{
										absolute: (target) => canonicalPath(workspace, target),
										canonical: workspace.canonical,
										localOf: runtime.localOf,
									},
									file,
								)
							)
								found.add(file.path);

						if (!isNamed) return found;

						if (!isPlainJson(path)) {
							// A script or a setting can use a name that a manifest maps.
							for (const token of tokensOf(text))
								if (!isRelative(token))
									for (const file of aliasedBy(token)) found.add(file);

							return found;
						}
					}

					// Any code can load a path from JSON, as it can load one from its own strings.
					const own =
						mayLoad || isNamed
							? isModule(path)
								? literalsOf(text)
								: literalsInJson(path, text)
							: [];

					for (const literal of [...own, ...data]) {
						if (literal.position === "static") continue;

						for (const file of namedBy(literal, mayLoad)) found.add(file.path);

						for (const file of aliasedBy(literal.text)) found.add(file);

						// A link or a manifest can lead to a file under a name that differs.
						if ((mayLoad || isRelative(literal.text)) && couldLoad(literal)) {
							const { files: loaded } = yield* runtime.resolve(
								path,
								literal.text,
								undefined,
							);

							for (const { real } of loaded) if (listed.has(real)) found.add(real);
						}
					}

					return found;
				}),

			/** Whether a package of the workspace has this name. */
			isPackage: (name: string) => packageNames.has(name),

			/** The paths from the root that a string leads to through a wildcard of a manifest. */
			mappedPaths: (text: string) => mappedBy(text).paths,

			/** The removable files that an import could mean when nothing resolves it. */
			similarTo: (specifier: string) =>
				files.flatMap((file) =>
					spellingsOf(specifier).some((spelling) =>
						endsLike(workspace.canonical(spelling), file),
					)
						? file.path
						: [],
				),

			/** The files that a loader with any base could load for a path. */
			candidates: (text: string) =>
				namesFile(text) && tailOf(text) !== ""
					? [
							...new Set(
								spellingsOf(text).flatMap((path) => scan?.endingWith(path) ?? []),
							),
						]
					: [],

			/** The manifests of the directories that a loader with any base could load. */
			manifests: (text: string) => [
				...new Set(spellingsOf(text).flatMap((path) => scan?.manifestsIn(path) ?? [])),
			],
		};
	});
