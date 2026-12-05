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
