import { describe, expect, it } from "vite-plus/test";

import { workspaceChanges } from "@/features/playground/changes";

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
