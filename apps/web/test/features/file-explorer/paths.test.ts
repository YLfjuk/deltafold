import { describe, expect, it } from "vite-plus/test";

import { workspaceTreePaths } from "@/features/file-explorer/paths";

describe("workspaceTreePaths", () => {
	const baseline = new Map([
		["app.json", "{}"],
		["legacy.json", "{}"],
	]);

	it("keeps deleted baseline files so the tree can mark them", () => {
		expect(workspaceTreePaths(baseline, new Map([["app.json", "{}"]]))).toEqual([
			"app.json",
			"legacy.json",
		]);
	});

	it("hides a deleted file whose path a live folder now uses", () => {
		const current = new Map([
			["app.json", "{}"],
			["legacy.json/notes.md", ""],
		]);

		expect(workspaceTreePaths(baseline, current)).toEqual(["app.json", "legacy.json/notes.md"]);
	});
});
