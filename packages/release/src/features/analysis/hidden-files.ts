import { Context, Effect } from "effect";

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
import { hasCodeExtension, isModule } from "./references.ts";
import type { Loadable, Resolved, RuntimeFiles } from "./runtime-files.ts";
import { isRelative } from "./syntax.ts";
import { anyCase, canonicalPath, patternOf } from "./workspace-scan.ts";

// One wildcard keeps the pattern short. It also matches `.css`, so check the files afterwards.
const code = ".[cmjtCMJT]*[sxSX]";
const endings = `{${code},/${anyCase("index")}${code},/${anyCase("package.json")}}`;
const extensionPattern = /\.[cm]?[jt]sx?$/i;
/** Whether a name starts with a dot and is not `.` or `..`. */
const isHidden = (segment: string) => /^\.(?!\.?$)/.test(segment) && segment !== ".deltafold";
/** What can stand before a word of a command, also as an escape such as `\t`. */
const separator = String.raw`(?:[\s=,(;&|<>]|\\[bfnrtv])`;
/** Where a name with a dot can start in a string or a command. An escape can hide the dot. */
const hiddenPattern = new RegExp(
	String.raw`[/\\"'\`}]\.(?!\.?[/\\"'\`])|${separator}\.["'\`\\]|${separator}\.[^\s./\\"'\`(][^\s/\\"'\`(]*(?:[\s/\\"'\`]|$)|(?:\s|\\[bfnrtv])\.[^\s/\\"'\`]*\)[^\s/\\"'\`]*[/\\]|%2e|\\[ux\d]`,
	"i",
);
/** Where a name from the `imports` of a manifest can start. */
const privatePattern = /["'`]#[^"'`\s]/;
/** Limits for one pattern. The walker takes a pattern with too many alternatives literally. */
const maximumNames = 40;
const maximumLength = 6000;

/**
 * How often one analysis can look for a hidden directory or for a path from one. It bounds the
 * search, and tests lower it.
 */
export const HiddenSearchLimit = Context.Reference<number>("@deltafold/release/HiddenSearchLimit", {
	defaultValue: () => 100_000,
});

/** Files that a path leads to, and the manifest entries that select them. */
type Found = {
	readonly files: Map<string, Loadable>;
	readonly inputs: Map<string, Resolved["inputs"][number]>;
};

/** Whether a file is in a directory that the search of the workspace skips. */
export const isInHidden = (path: string) => path.split("/").slice(0, -1).some(isHidden);

/** The end of a path from its first hidden directory. */
const hiddenTailOf = (text: string, isWord = false) => {
	// A loader does not start at a string such as `.ts`. A command can have such a name.
	if (!isWord && !/[/\\]/.test(text)) return undefined;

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
export const makeHiddenFiles = (
	workspace: TypeScript.Workspace,
	runtime: RuntimeFiles,
	maximumSteps: number,
) => {
	const visited: Array<string> = [];
	const tails = new Set<string>();
	/** The directories of the visited modules, and the root. */
	const directories = new Set(["."]);
	/** Strings from which a loader can start, by the part that ends with the hidden directory. */
	const starts = new Map<string, Set<string>>();
	/** Hidden directories from which a loader can start. */
	const bases = new Set<string>();
	const searched = new Set<string>();
	const tried = new Set<string>();
	/** The files that relative paths name from the bases, and the modules with these paths. */
	const reached = new Map<string, Array<Loadable>>();
	const names = new Map<string, Set<string>>();
	let readModules = 0;
	let usedBases = 0;
	let usedNames = 0;
	let steps = 0;
	/** The first path from which the search did not look for everything. */
	let unsearched: string | undefined;
	/** Whether another step from a path fits in the limit. */
	const canStep = (path: string) => {
		if (steps >= maximumSteps) unsearched ??= path;
		else steps++;

		return unsearched === undefined;
	};
	const addStart = (spelling: string) => {
		const tail = hiddenTailOf(spelling);

		if (tail === undefined) return;

		// The end of a path leaves out a last slash, which names a directory.
		const slash = /[/\\]$/.test(spelling) ? "/" : "";

		for (const entry of [`${tail}${slash}`, spelling]) {
			const segments = entry.split("/");
			const top = segments.slice(0, segments.findIndex(isHidden) + 1).join("/");

			if (top !== "" && !impossible.test(entry))
				starts.set(top, (starts.get(top) ?? new Set()).add(entry));
		}
	};
	/** What the search found, by the end of a path or by a relative path. */
	const found = new Map<string, Found>();
	const add = (name: string, { files, inputs }: Pick<Resolved, "files" | "inputs">) => {
		const known: Found = found.get(name) ?? { files: new Map(), inputs: new Map() };

		for (const file of files) known.files.set(file.path, file);

		for (const input of inputs) known.inputs.set(JSON.stringify(input), input);

		if (known.files.size + known.inputs.size > 0) found.set(name, known);
	};
	/** The end of a path as `found` has it. A disk that ignores case also ignores it here. */
	const keyOf = (spelling: string, isWord = false) =>
		hiddenTailOf(workspace.canonical(spelling), isWord);
	const isFolded = workspace.canonical("A") !== "A";
	// The search also sees the text between two strings, and Windows has no such file names.
	const impossible = /^[A-Za-z]:/.test(workspace.root) ? /["*<>|]|\$\{/ : /\$\{/;

	return {
		/** Finds the files that the strings of a module name from the module and from the root. */
		visit: ({ path, real }: Loadable, text: string) =>
			Effect.gen(function* () {
				visited.push(path);

				if (!isModule(real)) {
					for (const token of tokensOf(text)) {
						const tail = token.includes("*") ? undefined : keyOf(token, true);

						if (tail !== undefined) {
							tails.add(tail);
							addStart(token);
						}
					}

					return [];
				}

				const mayLoad = loadsValues(text);

				// A linked module can use its own path or its real path.
				for (const origin of new Set([path, real])) {
					directories.add(ReleaseSource.dirname(origin));

					// Any module can give its path or a fixed one to a loader in another module.
					if (isInHidden(origin)) bases.add(ReleaseSource.dirname(origin));
				}

				if (!mayLoad && !hiddenPattern.test(text) && !privatePattern.test(text)) return [];

				const literals = literalsOf(text);
				const files: Array<Loadable> = [];
				const origins = new Set([path, "package.json"]);

				for (const literal of literals) {
					const { position, text: name } = literal;

					// A command starts in some directory, and the search looks below each of them.
					if (position === "word") {
						const tail = keyOf(name, true);

						if (tail !== undefined) tails.add(tail);

						continue;
					}

					if (
						position === "static" ||
						position === "list" ||
						!(namesFile(name) || (mayLoad && isRelative(name)))
					)
						continue;

					for (const spelling of spellingsOf(name)) {
						// The name of a directory can be a whole argument of a command.
						const tail = keyOf(spelling, true);
						addStart(spelling);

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

			// Nothing that it could still find changes the result.
			if (unsearched !== undefined) return results;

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
				const patterns = batch.map(({ pattern }) => pattern);
				const name = patterns.length === 1 ? patterns.join("") : `{${patterns.join(",")}}`;

				for (const path of yield* workspace.match(
					[`**/{,.deltafold/**/}${name}${endings}`],
					{ complete: true },
				)) {
					const isManifest = isPackageManifest(path);

					if (!isManifest && !(hasCodeExtension(path) && isModule(path))) continue;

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
				for (const [top, paths] of starts) {
					// Most directories do not have the hidden one, so look for it before each path.
					if (!canStep(directory)) return results;

					if (!(yield* runtime.exists(ReleaseSource.join(directory, top)))) continue;

					for (const start of paths) {
						const path = ReleaseSource.join(directory, start);
						const isDirectory = start.endsWith("/");
						const key = isDirectory ? `${path}/` : path;

						if (tried.has(key)) continue;

						if (!canStep(path)) return results;

						tried.add(key);

						// The loader starts beside this path, which does not have to exist.
						if (isInHidden(path)) bases.add(ReleaseSource.dirname(path));

						// The path can also be the directory itself.
						if (
							isDirectory ||
							((yield* runtime.exists(path)) &&
								(yield* runtime.textOf(path)) === undefined)
						)
							bases.add(path);
					}
				}

			if (bases.size === 0) return results;

			for (; readModules < visited.length; readModules++) {
				const path = visited[readModules] ?? "";
				const text = (yield* runtime.textOf(path)) ?? "";

				for (const name of isModule(path)
					? literalsOf(text).flatMap((literal) =>
							couldLoad(literal) ? literal.text : [],
						)
					: tokensOf(text))
					if (isRelative(name)) names.set(name, (names.get(name) ?? new Set()).add(path));
			}

			const fixed = [...names.keys()];

			for (const [index, base] of [...bases].entries())
				for (const name of index < usedBases ? fixed.slice(usedNames) : fixed) {
					if (!canStep(base)) return results;

					const loaded = yield* runtime.resolve(`${base}/_`, name, undefined);
					add(name, loaded);

					if (loaded.files.length > 0)
						reached.set(name, [...(reached.get(name) ?? []), ...loaded.files]);
				}

			usedBases = bases.size;
			usedNames = fixed.length;

			for (const [name, files] of reached)
				for (const from of names.get(name) ?? []) results.push({ from, files });

			return results;
		}),

		/** The first path from which the search did not look for everything, because of its limit. */
		unsearched: () => unsearched,

		/** What the search found for a string. */
		named: (name: string) => {
			const files = new Map<string, Loadable>();
			const inputs = new Map<string, Resolved["inputs"][number]>();

			for (const key of new Set([
				name,
				...spellingsOf(name).map((spelling) => keyOf(spelling, true)),
			])) {
				const known = found.get(key ?? "");

				for (const [path, file] of known?.files ?? []) files.set(path, file);

				for (const [id, input] of known?.inputs ?? []) inputs.set(id, input);
			}

			return { files: [...files.values()], inputs: [...inputs.values()] };
		},
	};
};
