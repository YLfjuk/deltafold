import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import {
	couldLoad,
	literalsOf,
	nameOf,
	namesFile,
	passesLoader,
	spellingsOf,
	tailOf,
	tokensOf,
} from "./mentions.ts";
import { isCode } from "./references.ts";
import type { Loadable, RuntimeFiles } from "./runtime-files.ts";
import { isRelative } from "./syntax.ts";
import { canonicalPath } from "./workspace-scan.ts";

const endings =
	"{.{ts,tsx,mts,cts,js,jsx,mjs,cjs},/index.{ts,tsx,mts,cts,js,jsx,mjs,cjs},/package.json}";
/** Whether a name starts with a dot and is not `.` or `..`. */
const isHidden = (segment: string) => /^\.(?!\.?$)/.test(segment) && segment !== ".deltafold";
/** Where a name with a dot can start in a string. A URL can escape the dot. */
const hiddenPattern = /[/\\"'`}]\.(?!\.?[/\\"'`])|%2e/i;
/** Limits for one pattern. The walker takes a pattern with too many alternatives literally. */
const maximumNames = 50;
const maximumLength = 2000;
/** The characters that have a meaning in a pattern. */
const patternCharacters = /[*?{}()[\]!|,\\]/g;

/** Whether a file is in a directory that the search of the workspace skips. */
const isInHidden = (path: string) => path.split("/").slice(0, -1).some(isHidden);

/** The end of a path from its first hidden directory, without an extension. */
const hiddenTailOf = (text: string) => {
	// A string such as `.ts` is an extension, and not a path.
	if (!/[/\\]/.test(text)) return undefined;

	const tail = tailOf(text).replace(/\.[cm]?[jt]sx?$/, "");
	const segments = tail.split("/");

	return segments.some(isHidden)
		? segments.slice(segments.findIndex((segment) => segment.startsWith("."))).join("/")
		: undefined;
};

/** Splits names into groups that each fit in one pattern. */
const batchesOf = (names: ReadonlyArray<string>) => {
	const batches: Array<Array<string>> = [];
	let length = 0;

	for (const name of names) {
		const last = batches.at(-1);
		length += name.length + 1;

		if (last !== undefined && last.length < maximumNames && length <= maximumLength)
			last.push(name);
		else {
			batches.push([name]);
			length = name.length + 1;
		}
	}

	return batches;
};

/**
 * Finds the code in hidden directories that a fixed path leads to. The search of the
 * workspace skips these directories, but their code can load a removable file too.
 *
 * A loader can come from another module, so a path can start in a directory that its own
 * module does not show. Analysis looks for a path with a hidden directory below every
 * directory. Another relative path leads to hidden code only when the loader starts in a
 * hidden directory itself.
 */
export const makeHiddenFiles = (workspace: TypeScript.Workspace, runtime: RuntimeFiles) => {
	const visited: Array<string> = [];
	const tails = new Set<string>();
	/** Paths in hidden directories from which a loader can start. */
	const bases = new Set<string>();
	const searched = new Set<string>();
	const tried = new Set<string>();
	/** What the search found, by the end of a path or by a relative path. */
	const found = new Map<string, Map<string, Loadable>>();
	const add = (name: string, files: ReadonlyArray<Loadable>) => {
		const known = found.get(name) ?? new Map<string, Loadable>();

		for (const file of files) known.set(file.path, file);

		if (known.size > 0) found.set(name, known);
	};

	return {
		/** Finds the files that the strings of a module name from the module and from the root. */
		visit: (path: string, text: string) =>
			Effect.gen(function* () {
				if (!isCode(path)) {
					for (const token of tokensOf(text)) {
						const tail = token.includes("*") ? undefined : hiddenTailOf(token);

						if (tail !== undefined) tails.add(tail);
					}

					return [];
				}

				visited.push(path);
				const holdsLoader = passesLoader(text);

				if (holdsLoader && isInHidden(path)) bases.add(path);

				if (!holdsLoader && !hiddenPattern.test(text)) return [];

				const literals = literalsOf(text);
				const files: Array<Loadable> = [];
				const origins = new Set([path, "package.json"]);

				if (holdsLoader)
					for (const { position, text: name } of literals) {
						if (position === "static" || hiddenTailOf(name) === undefined) continue;

						// The loader can start at this path, which can be a directory.
						for (const origin of origins)
							for (const base of [name, `${name}/_`]) {
								const start = ReleaseSource.join(
									ReleaseSource.dirname(origin),
									base,
								);

								if (
									isInHidden(start) &&
									(yield* runtime.exists(ReleaseSource.dirname(start)))
								)
									bases.add(start);
							}
					}

				for (const literal of literals) {
					const { position, text: name } = literal;

					if (position === "static" || !namesFile(name)) continue;

					for (const spelling of spellingsOf(name)) {
						const tail = hiddenTailOf(spelling);

						if (tail !== undefined) tails.add(tail);
					}

					if (!isRelative(name) && !(holdsLoader && couldLoad(literal))) continue;

					for (const origin of origins)
						files.push(...(yield* runtime.resolve(origin, name, undefined)).files);
				}

				return files;
			}),

		/**
		 * Finds the files that the visited strings name from any other directory. Call it again
		 * after visiting what it finds. It fails for a link and for a directory that cannot be
		 * listed, because the result is then incomplete.
		 */
		search: Effect.gen(function* () {
			const files: Array<Loadable> = [];
			const next = [...tails].filter((tail) => !searched.has(tail));

			for (const tail of next) searched.add(tail);

			for (const batch of batchesOf(next)) {
				// Such a character stands for any character, so check the paths afterwards.
				const names = batch.map((tail) => tail.replace(patternCharacters, "?"));
				const name = names.length === 1 ? names.join("") : `{${names.join(",")}}`;
				const forms = batch.map((tail) => ({
					tail,
					end: `/${workspace.canonical(tail)}`,
				}));

				for (const path of yield* workspace.match(
					[`**/{,.deltafold/**/}${name}${endings}`],
					{ complete: true },
				)) {
					const isManifest = path.endsWith("/package.json");
					const loaded = isManifest
						? (yield* runtime.resolve(path, ".", undefined)).files
						: [{ path, real: path }];
					const absolute = canonicalPath(workspace, path);
					const stems = isManifest
						? [ReleaseSource.dirname(absolute)]
						: nameOf(path, absolute).forms;

					for (const { end, tail } of forms)
						if (stems.some((stem) => stem.endsWith(end))) {
							add(tail, loaded);
							files.push(...loaded);
						}
				}
			}

			if (bases.size === 0) return files;

			const names = new Set<string>();

			for (const path of visited)
				for (const literal of literalsOf((yield* runtime.textOf(path)) ?? ""))
					if (isRelative(literal.text) && couldLoad(literal)) names.add(literal.text);

			for (const base of bases)
				for (const name of names) {
					const key = JSON.stringify([base, name]);

					if (tried.has(key)) continue;

					tried.add(key);
					const { files: loaded } = yield* runtime.resolve(base, name, undefined);
					add(name, loaded);
					files.push(...loaded);
				}

			return files;
		}),

		/** The files that the search found for a string. */
		named: (name: string) => {
			const files = new Map(found.get(name));

			for (const spelling of spellingsOf(name))
				for (const [path, file] of found.get(hiddenTailOf(spelling) ?? "") ?? [])
					files.set(path, file);

			return [...files.values()];
		},
	};
};
