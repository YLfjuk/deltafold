import { describe, expect, it } from "vite-plus/test";

import { latestSnapshot } from "@/lib/docs/released";

const metaPaths = [
	"/content/snapshots/deltafold/0.2.2/meta.json",
	"/content/snapshots/deltafold/0.10.0/meta.json",
	"/content/snapshots/deltafold/1.0.0-beta.1/meta.json",
	"/content/snapshots/release/0.0.1/meta.json",
];

describe("latestSnapshot", () => {
	it("finds the newest stable snapshot of a package", () => {
		expect(latestSnapshot("deltafold", metaPaths)).toBe("0.10.0");
		expect(latestSnapshot("release", metaPaths)).toBe("0.0.1");
	});

	it("has no version for a package with only next docs", () => {
		expect(latestSnapshot("typescript", metaPaths)).toBeUndefined();
	});
});
