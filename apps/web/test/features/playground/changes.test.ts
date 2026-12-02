import { describe, expect, it } from "vite-plus/test";

import { workspaceChanges, workspaceTreePaths } from "@/features/playground/changes";

describe("workspaceChanges", () => {
	it("reports added, modified, and deleted files by path", () => {
		const baseline = new Map([
			["a.json", "1"],
			["b.json", "2"],
			["c.json", "3"],
		]);
		const current = new Map([
			["a.json", "1"],
			["b.json", "20"],
			["d.json", "4"],
		]);

		expect(workspaceChanges(baseline, current)).toEqual([
			{ path: "b.json", status: "modified" },
			{ path: "c.json", status: "deleted" },
			{ path: "d.json", status: "added" },
		]);
	});
});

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
