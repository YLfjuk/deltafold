import { Array as Arr, Effect, Order, PathFilter } from "effect";
import type { FileSystem } from "effect";

import type { Paths } from "./paths.ts";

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
			fs.glob(
				PathFilter.select([
					PathFilter.include(pattern, { dot: false }),
					...exclude.map((excluded) => PathFilter.exclude(excluded)),
				]),
				{ root: location.toFs("") },
			),
		),
		(results) => Arr.sort([...new Set(results.flat())], Order.String),
	);
