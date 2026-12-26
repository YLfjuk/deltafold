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
	literalsOf,
	loadsValues,
	manifestNames,
	nameOf,
	namesFile,
	spellingsOf,
	tailOf,
	wordsOf,
} from "./mentions.ts";
import { mappingsOf, packageNameOf, readModuleMap } from "./module-map.ts";
import type { RuntimeFiles } from "./runtime-files.ts";
import { isDeclarationFile, isRelative, withoutByteOrderMark } from "./syntax.ts";
import type { WorkspaceScan } from "./workspace-scan.ts";
import { canonicalPath, scanWorkspace } from "./workspace-scan.ts";

const concurrency = 8;
const extensionPattern = /\.[cm]?[jt]sx?$/i;

/** Whether a path ends like code. A directory can have the name of a declaration file. */
export const hasCodeExtension = (path: string) => extensionPattern.test(path);

export const isCode = (path: string) => hasCodeExtension(path) && !isDeclarationFile(path);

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

					for (const { specifier, target } of manifest === undefined
						? []
						: mappingsOf(manifest)) {
						const absolute = canonicalPath(
							workspace,
							ReleaseSource.join(ReleaseSource.dirname(path), target),
						);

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

		/** Most files mention no name of a removable file, so they need no closer look. */
		const isRelevant = (text: string) =>
			// A URL and a string can escape any character of a name.
			/%[\da-f]{2}|\\u[\da-f]{4}/i.test(text) ||
			names.some((name) => text.includes(name)) ||
			[...aliases.keys()].some((name) => text.includes(name)) ||
			(hasIndex && /["'`]\.{1,2}\/?["'`]/.test(text));

		/** The removable files that a string outside an import could lead to from any directory. */
		const namedBy = (literal: Literal, mayLoad: boolean) => {
			const { position, text } = literal;
			const spellings = spellingsOf(text).map(workspace.canonical);
			// A command holds paths between other words. Prose rarely has one with an extension.
			const words = /\s/.test(text)
				? wordsOf(text)
						.filter((word) => /[\\/]/.test(word) && extensionPattern.test(word))
						.map(workspace.canonical)
				: [];

			// Every directory can have an index, so its name alone needs a loader beside it.
			if (!mayLoad && isIndexName(text)) return [];

			return files.filter((file) => {
				if (
					[...spellings, ...words].some((spelling) =>
						couldName({ ...literal, text: spelling }, file),
					)
				)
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
					const folded = workspace.canonical(text);
					const mayLoad = loadsValues(text);

					if (!isCode(path)) {
						// A command can put quotes and escapes inside a name.
						const plain = workspace.canonical(text.replace(/[\\"']/g, ""));

						for (const file of folded.includes("*") ||
						isRelevant(folded) ||
						isRelevant(plain)
							? files
							: [])
							if (
								manifestNames(
									text,
									path,
									{
										absolute: (target) => canonicalPath(workspace, target),
										canonical: workspace.canonical,
									},
									file,
								)
							)
								found.add(file.path);

						return found;
					}

					const own = mayLoad || isRelevant(folded) ? literalsOf(text) : [];

					for (const literal of [...own, ...data]) {
						if (literal.position === "static") continue;

						for (const file of namedBy(literal, mayLoad)) found.add(file.path);

						for (const spelling of spellingsOf(literal.text).map(workspace.canonical))
							for (const name of [
								spelling,
								spelling.slice(packageNameOf(spelling).length),
							])
								for (const file of aliases.get(name) ?? []) found.add(file);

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
