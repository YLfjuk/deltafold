import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Named } from "./mentions.ts";
import { isPackageManifest, nameOf, tailOf } from "./mentions.ts";
import { isDeclarationFile } from "./syntax.ts";

/** A pattern that also matches in capital letters. A disk can hold `Index.JS`. */
export const anyCase = (pattern: string) =>
	pattern.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

/** The characters that have a meaning in a pattern. */
const patternCharacters = /[*?{}()[\]!|,\\]/;

/**
 * A pattern for a path. `?` stands for a character with a meaning in a pattern, so the pattern
 * can match more than the path. A folded path also matches in capital letters.
 */
export const patternOf = (path: string, isFolded: boolean) =>
	Array.from(path, (character) => {
		if (patternCharacters.test(character)) return "?";

		const upper = character.toUpperCase();

		if (!isFolded || upper === character) return character;

		return /[a-z]/.test(character) ? anyCase(character) : "?";
	}).join("");

const code = anyCase("*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
const data = anyCase("*.json");
/** The JSON files whose text has a meaning for a loader, whether or not a module reads them. */
const configPattern = /(?:^|\/)(?:package|[jt]sconfig(?:\.[^/]*)?)\.json$/i;

/**
 * Wildcards skip hidden directories such as `.git`, and matching never enters
 * `node_modules` or a linked directory, so the release sources need their own pattern.
 */
const patterns = [
	`**/${code}`,
	`**/.deltafold/**/${code}`,
	`**/${data}`,
	`**/.deltafold/**/${data}`,
];

/** The key of a path, for comparisons on a disk that can ignore letter case. */
export const canonicalPath = (workspace: TypeScript.Workspace, path: string) =>
	workspace.canonical(workspace.absolute(path));

/** Whether a path is a JSON file that is no manifest and no config. */
export const isPlainJson = (path: string) => /\.json$/i.test(path) && !configPattern.test(path);

/** The code and the JSON files of a workspace. */
export type WorkspaceScan = {
	/** Root-relative. No path leads through a link. */
	readonly paths: ReadonlySet<string>;
	/**
	 * The files that a path could name from some directory, without plain JSON. Many of those
	 * have the same name, so only a known directory shows which one a path means.
	 */
	readonly endingWith: (path: string) => ReadonlyArray<string>;
	/** The `package.json` of each directory that a path could name from some directory. */
	readonly manifestsIn: (path: string) => ReadonlyArray<string>;
};

/**
 * It fails for a link that a pattern matches and for a directory that cannot be listed,
 * because the scan is then incomplete.
 */
export const scanWorkspace = (workspace: TypeScript.Workspace) =>
	Effect.map(workspace.match(patterns, { complete: true }), (matched): WorkspaceScan => {
		const paths = matched.filter((path) => !isDeclarationFile(path));
		const byName = new Map<string, Array<Named>>();
		const packages = paths
			.filter((path) => path.includes("/") && isPackageManifest(path))
			.map((path) => ({
				path,
				directory: ReleaseSource.dirname(canonicalPath(workspace, path)),
			}));

		for (const path of paths) {
			if (isPlainJson(path)) continue;

			const file = nameOf(path, canonicalPath(workspace, path));

			for (const form of file.forms) {
				const name = form.slice(form.lastIndexOf("/") + 1);
				const known = byName.get(name);

				if (known === undefined) byName.set(name, [file]);
				else known.push(file);
			}
		}

		return {
			paths: new Set(paths),
			endingWith: (path) => {
				const tail = `/${workspace.canonical(tailOf(path))}`;
				const [stem = ""] = nameOf(path, tail).forms;

				// A directory can also have a name such as `file.js`.
				return [...new Set([stem, tail])].flatMap((form) =>
					(byName.get(form.slice(form.lastIndexOf("/") + 1)) ?? []).flatMap((file) =>
						file.forms.some((other) => other.endsWith(form)) ? file.path : [],
					),
				);
			},
			manifestsIn: (path) => {
				const end = workspace.canonical(tailOf(path));

				return packages.flatMap((file) =>
					end !== "" && file.directory.endsWith(`/${end}`) ? file.path : [],
				);
			},
		};
	});
