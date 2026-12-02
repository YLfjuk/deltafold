import type { GitStatusEntry } from "@pierre/trees";

import type { Files } from "./runtime";

/** Compares the workspace with its starting files, the way `git status` compares a work tree. */
export function workspaceChanges(baseline: Files, current: Files): GitStatusEntry[] {
	const changes: GitStatusEntry[] = [];

	for (const [path, content] of current) {
		const original = baseline.get(path);
		if (original === undefined) changes.push({ path, status: "added" });
		else if (original !== content) changes.push({ path, status: "modified" });
	}
	for (const path of baseline.keys()) {
		if (!current.has(path)) changes.push({ path, status: "deleted" });
	}

	return changes.toSorted((a, b) => a.path.localeCompare(b.path));
}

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
