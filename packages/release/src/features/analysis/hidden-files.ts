import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Literal } from "./mentions.ts";
import { literalsOf, namesFile, passesLoader, spellingsOf, tailOf, tokensOf } from "./mentions.ts";
import { isCode } from "./references.ts";
import type { Loadable, RuntimeFiles } from "./runtime-files.ts";
import { isRelative } from "./syntax.ts";

const endings =
	"{.{ts,tsx,mts,cts,js,jsx,mjs,cjs},/index.{ts,tsx,mts,cts,js,jsx,mjs,cjs},/package.json}";
/** Whether a name starts with a dot and is not `.` or `..`. */
const isHidden = (segment: string) => /^\.(?!\.?$)/.test(segment) && segment !== ".deltafold";
/** Where a name with a dot can start in a string. A URL can escape the dot. */
const hiddenPattern = /[/\\"'`}]\.(?!\.?[/\\"'`])|%2e/i;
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

/** The strings outside the imports of a module that a loader could get as a path. */
const pathsIn = (literals: ReadonlyArray<Literal>) =>
	literals.filter(
		({ position, text: name }) =>
			position !== "static" &&
			namesFile(name) &&
			(position === "call" || spellingsOf(name).some(isCode)),
	);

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
				const found: Array<Loadable> = [];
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

				for (const { position, text: name } of pathsIn(literals)) {
					for (const spelling of spellingsOf(name)) {
						const tail = hiddenTailOf(spelling);

						if (tail !== undefined) tails.add(tail);
					}

					if (!isRelative(name) && !(holdsLoader && position === "call")) continue;

					for (const origin of origins)
						found.push(...(yield* runtime.resolve(origin, name, undefined)).files);
				}

				return found;
			}),

		/**
		 * Finds the files that the visited strings name from any other directory. Call it again
		 * after visiting what it finds. It fails for a link, because the result is then
		 * incomplete.
		 */
		search: Effect.gen(function* () {
			const found: Array<Loadable> = [];
			const next = [...tails].filter((tail) => !searched.has(tail));

			for (const tail of next) searched.add(tail);

			if (next.length > 0) {
				// Such a character stands for any character, so the search can only find more.
				const names = next.map((tail) => tail.replace(patternCharacters, "?"));
				const name = names.length === 1 ? names.join("") : `{${names.join(",")}}`;

				for (const path of yield* workspace.match([
					`**/${name}${endings}`,
					`**/.deltafold/**/${name}${endings}`,
				])) {
					if (isCode(path)) found.push({ path, real: path });
					else if (path.endsWith("/package.json"))
						found.push(...(yield* runtime.resolve(path, ".", undefined)).files);
				}
			}

			if (bases.size === 0) return found;

			const names = new Set<string>();

			for (const path of visited)
				for (const { text: name } of pathsIn(
					literalsOf((yield* runtime.textOf(path)) ?? ""),
				))
					if (isRelative(name)) names.add(name);

			for (const base of bases)
				for (const name of names) {
					const key = JSON.stringify([base, name]);

					if (tried.has(key)) continue;

					tried.add(key);
					found.push(...(yield* runtime.resolve(base, name, undefined)).files);
				}

			return found;
		}),
	};
};
