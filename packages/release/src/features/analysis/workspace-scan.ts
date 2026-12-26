import { Effect } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Named } from "./mentions.ts";
import { nameOf, tailOf } from "./mentions.ts";
import { isDeclarationFile } from "./syntax.ts";

const code = "*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const manifests = "{package,tsconfig,tsconfig.*,jsconfig,jsconfig.*}.json";

/**
 * Wildcards skip hidden directories such as `.git`, and matching never enters
 * `node_modules` or a linked directory, so the release sources need their own pattern.
 */
const patterns = [
	`**/${code}`,
	`**/.deltafold/**/${code}`,
	`**/${manifests}`,
	`**/.deltafold/**/${manifests}`,
];

/** The key of a path, for comparisons on a disk that can ignore letter case. */
export const canonicalPath = (workspace: TypeScript.Workspace, path: string) =>
	workspace.canonical(workspace.absolute(path));

/** The code and manifests of a workspace. */
export type WorkspaceScan = {
	/** Root-relative. No path leads through a link. */
	readonly paths: ReadonlySet<string>;
	/** The files that a path could name from some directory. */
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
			.filter((path) => path.endsWith("/package.json"))
			.map((path) => ({
				path,
				directory: ReleaseSource.dirname(canonicalPath(workspace, path)),
			}));

		for (const path of paths) {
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
				const [form = ""] = nameOf(path, `/${workspace.canonical(tailOf(path))}`).forms;
				const found = byName.get(form.slice(form.lastIndexOf("/") + 1)) ?? [];

				return found.flatMap((file) =>
					file.forms.some((other) => other.endsWith(form)) ? file.path : [],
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
