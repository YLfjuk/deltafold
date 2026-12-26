import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import {
	couldLoad,
	isPackageManifest,
	literalsOf,
	loadsValues,
	nameOf,
	namesFile,
	spellingsOf,
	tailOf,
	tokensOf,
} from "./mentions.ts";
import { isCode } from "./references.ts";
import type { Loadable, Resolved, RuntimeFiles } from "./runtime-files.ts";
import { isRelative } from "./syntax.ts";
import { anyCase, canonicalPath, patternOf } from "./workspace-scan.ts";

// One wildcard keeps the pattern short. It also matches `.css`, so check the files afterwards.
const code = ".[cmjtCMJT]*[sxSX]";
const endings = `{${code},/${anyCase("index")}${code},/${anyCase("package.json")}}`;
const extensionPattern = /\.[cm]?[jt]sx?$/i;
/** Whether a name starts with a dot and is not `.` or `..`. */
const isHidden = (segment: string) => /^\.(?!\.?$)/.test(segment) && segment !== ".deltafold";
/** Where a name with a dot can start in a string. A URL can escape the dot. */
const hiddenPattern = /[/\\"'`}]\.(?!\.?[/\\"'`])|%2e/i;
/** Text between two strings, a pattern, or a template, which is no path to start from. */
const codePattern = /["'`*<>|\n]|\$\{/;
/** Where a name from the `imports` of a manifest can start. */
const privatePattern = /["'`]#[^"'`\s]/;
/** Limits for one pattern. The walker takes a pattern with too many alternatives literally. */
const maximumNames = 40;
const maximumLength = 6000;
/** Files that a path leads to, and the manifest entries that select them. */
type Found = {
	readonly files: Map<string, Loadable>;
	readonly inputs: Map<string, Resolved["inputs"][number]>;
};

/** Whether a file is in a directory that the search of the workspace skips. */
const isInHidden = (path: string) => path.split("/").slice(0, -1).some(isHidden);

/** The end of a path from its first hidden directory. */
const hiddenTailOf = (text: string) => {
	// A string such as `.ts` is an extension, and not a path.
	if (!/[/\\]/.test(text)) return undefined;

	const segments = tailOf(text).split("/");

	return segments.some(isHidden)
		? segments.slice(segments.findIndex((segment) => segment.startsWith("."))).join("/")
		: undefined;
};

type Name = { readonly tail: string; readonly stem: string; readonly pattern: string };

/** Splits names into groups that each fit in one pattern. */
const batchesOf = (names: ReadonlyArray<Name>) => {
	const batches: Array<Array<Name>> = [];
	let length = 0;

	for (const name of names) {
		const last = batches.at(-1);
		length += name.pattern.length + 1;

		if (last !== undefined && last.length < maximumNames && length <= maximumLength)
			last.push(name);
		else {
			batches.push([name]);
			length = name.pattern.length + 1;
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
	/** The directories of the visited modules, and the root. */
	const directories = new Set(["."]);
	/** Strings with a hidden directory from which a loader can start. */
	const starts = new Set<string>();
	/** Hidden directories from which a loader can start. */
	const bases = new Set<string>();
	const searched = new Set<string>();
	const tried = new Set<string>();
	/** What the search found, by the end of a path or by a relative path. */
	const found = new Map<string, Found>();
	const add = (name: string, { files, inputs }: Pick<Resolved, "files" | "inputs">) => {
		const known: Found = found.get(name) ?? { files: new Map(), inputs: new Map() };

		for (const file of files) known.files.set(file.path, file);

		for (const input of inputs) known.inputs.set(JSON.stringify(input), input);

		if (known.files.size + known.inputs.size > 0) found.set(name, known);
	};
	/** The end of a path as `found` has it. A disk that ignores case also ignores it here. */
	const keyOf = (spelling: string) => hiddenTailOf(workspace.canonical(spelling));
	const isFolded = workspace.canonical("A") !== "A";

	return {
		/** Finds the files that the strings of a module name from the module and from the root. */
		visit: (path: string, text: string) =>
			Effect.gen(function* () {
				if (!isCode(path)) {
					for (const token of tokensOf(text)) {
						const tail = token.includes("*") ? undefined : keyOf(token);

						if (tail !== undefined) tails.add(tail);
					}

					return [];
				}

				visited.push(path);
				const mayLoad = loadsValues(text);

				directories.add(ReleaseSource.dirname(path));

				// Any module can give its path or a fixed one to a loader in another module.
				if (isInHidden(path)) bases.add(ReleaseSource.dirname(path));

				if (!mayLoad && !hiddenPattern.test(text) && !privatePattern.test(text)) return [];

				const literals = literalsOf(text);
				const files: Array<Loadable> = [];
				const origins = new Set([path, "package.json"]);

				for (const literal of literals) {
					const { position, text: name } = literal;

					if (
						position === "static" ||
						!(namesFile(name) || (mayLoad && isRelative(name)))
					)
						continue;

					for (const spelling of spellingsOf(name)) {
						const tail = keyOf(spelling);
						const start = hiddenTailOf(spelling);

						if (start === undefined) continue;

						for (const entry of [start, spelling])
							if (!codePattern.test(entry)) starts.add(entry);

						if (tail !== undefined) tails.add(tail);
					}

					if (
						!isRelative(name) &&
						!name.startsWith("#") &&
						!(mayLoad && couldLoad(literal))
					)
						continue;

					for (const origin of origins)
						files.push(...(yield* runtime.resolve(origin, name, undefined)).files);
				}

				return files;
			}),

		/**
		 * Finds the files that the visited strings name from any other directory, with the file
		 * that leads to them: a manifest, or the module that has the string. Call it again
		 * after visiting what it finds. It fails for a link and for a directory that cannot be
		 * listed, because the result is then incomplete.
		 */
		search: Effect.gen(function* () {
			const results: Array<{ readonly from: string; readonly files: Resolved["files"] }> = [];
			const next = [...tails].filter((tail) => !searched.has(tail));

			for (const tail of next) searched.add(tail);

			for (const batch of batchesOf(
				next.map((tail) => {
					const stem = tail.replace(extensionPattern, "");
					const pattern = patternOf(stem, isFolded);
					const extension = patternOf(tail.slice(stem.length), isFolded);

					// A directory can also have a name such as `file.js`.
					return {
						tail,
						stem,
						pattern: extension === "" ? pattern : `${pattern}{,${extension}}`,
					};
				}),
			)) {
				const names = batch.map(({ pattern }) => pattern);
				const name = names.length === 1 ? names.join("") : `{${names.join(",")}}`;

				for (const path of yield* workspace.match(
					[`**/{,.deltafold/**/}${name}${endings}`],
					{ complete: true },
				)) {
					const isManifest = isPackageManifest(path);

					if (!isManifest && !isCode(path)) continue;

					const loaded = isManifest
						? yield* runtime.resolve(path, ".", undefined)
						: { files: [{ path, real: path }], inputs: [] };
					const absolute = canonicalPath(workspace, path);
					const stems = isManifest
						? [ReleaseSource.dirname(absolute)]
						: nameOf(path, absolute).forms;

					// A pattern can match more than its path.
					for (const { stem, tail } of batch)
						if (
							stems.some(
								(other) =>
									other.endsWith(`/${tail}`) ||
									(!isManifest && other.endsWith(`/${stem}`)),
							)
						) {
							add(tail, loaded);
							results.push({ from: path, files: loaded.files });
						}
				}
			}

			// The module that makes a loader can be in another directory than the string.
			for (const directory of directories)
				for (const start of starts) {
					const path = ReleaseSource.join(directory, start);

					if (tried.has(path)) continue;

					tried.add(path);

					const segments = path.split("/");
					const top = segments.slice(0, segments.findIndex(isHidden) + 1).join("/");

					if (top === "" || !(yield* runtime.exists(top))) continue;

					// The loader can start at this path, which can be a directory. It does not have to exist.
					for (const base of [ReleaseSource.dirname(path), path])
						if (isInHidden(`${base}/_`)) bases.add(base);
				}

			if (bases.size === 0) return results;

			const names = new Map<string, Set<string>>();

			for (const path of visited)
				for (const literal of literalsOf((yield* runtime.textOf(path)) ?? ""))
					if (isRelative(literal.text) && couldLoad(literal))
						names.set(literal.text, (names.get(literal.text) ?? new Set()).add(path));

			for (const base of bases)
				for (const [name, sources] of names) {
					const key = JSON.stringify([base, name, sources.size]);

					if (tried.has(key)) continue;

					tried.add(key);
					const loaded = yield* runtime.resolve(`${base}/_`, name, undefined);
					add(name, loaded);

					for (const from of sources) results.push({ from, files: loaded.files });
				}

			return results;
		}),

		/** What the search found for a string. */
		named: (name: string) => {
			const files = new Map<string, Loadable>();
			const inputs = new Map<string, Resolved["inputs"][number]>();

			for (const key of new Set([name, ...spellingsOf(name).map(keyOf)])) {
				const known = found.get(key ?? "");

				for (const [path, file] of known?.files ?? []) files.set(path, file);

				for (const [id, input] of known?.inputs ?? []) inputs.set(id, input);
			}

			return { files: [...files.values()], inputs: [...inputs.values()] };
		},
	};
};
