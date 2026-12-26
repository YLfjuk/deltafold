import { Array as Arr, Effect, Order, PathFilter } from "effect";
import type { FileSystem } from "effect";

import type { Paths } from "./paths.ts";

/** Discovery and steps never look inside these. */
export const alwaysSkipped = ["**/node_modules", "**/.git"];

/** Makes glob syntax in a path match as text. */
export const escapeGlob = (path: string) => path.replace(/[\\*?[\]{}]/g, "\\$&");

/** The directory in which every match of a pattern lies. */
export const literalBase = (pattern: string) => {
	const parts = pattern.split("/");
	const wildcard = parts.findIndex((part) => /[\\*?[\]{}]/.test(part));

	return parts.slice(0, wildcard === -1 ? -1 : wildcard).join("/");
};

const filterOf = (pattern: string, exclude: ReadonlyArray<string>) =>
	PathFilter.select([
		PathFilter.include(pattern, { dot: false }),
		...exclude.map((excluded) => PathFilter.exclude(excluded)),
	]);

/** Whether `globAll` would return the file if it were on disk. */
export const matchesGlob = (
	path: string,
	patterns: ReadonlyArray<string>,
	exclude: ReadonlyArray<string>,
) => patterns.some((pattern) => !PathFilter.excludes(filterOf(pattern, exclude), path));

/**
 * Returns sorted workspace-relative paths. The workspace root is the walk's `root`, so it
 * is never read as glob syntax. Wildcards skip names that start with `.` unless the
 * pattern writes the `.`, and a leading `!` is part of a name.
 */
export const globAll = (
	fs: FileSystem.FileSystem,
	location: Paths,
	patterns: ReadonlyArray<string>,
	exclude: ReadonlyArray<string>,
) =>
	Effect.map(
		Effect.forEach(patterns, (pattern) =>
			fs.glob(filterOf(pattern, exclude), { root: location.toFs("") }),
		),
		(results) => Arr.sort([...new Set(results.flat())], Order.String),
	);
