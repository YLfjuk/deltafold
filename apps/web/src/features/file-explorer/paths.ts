import type { Files } from "@/features/workspace";

/**
 * The paths the file tree shows: every live file, plus deleted baseline files so the tree can
 * mark and restore them. A deleted path that a live file or folder now uses stays hidden until
 * it is free again, since one path cannot be both a file and a folder.
 */
export function workspaceTreePaths(baseline: Files, current: Files): string[] {
	const live = [...current.keys()];
	const deleted = [...baseline.keys()].filter(
		(path) =>
			!current.has(path) &&
			!live.some((other) => other.startsWith(`${path}/`) || path.startsWith(`${other}/`)),
	);
	return [...live, ...deleted].toSorted();
}

/** The paths that contain the filter query, ignoring case. */
export function filterPaths(paths: readonly string[], query: string): string[] {
	const normalized = query.trim().toLowerCase();

	if (normalized === "") return [...paths];

	return paths.filter((path) => path.toLowerCase().includes(normalized));
}
