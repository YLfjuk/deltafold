import { Result } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { findGuidePackage, upgradeGuide } from "@/features/upgrade-guide";

const example = findGuidePackage("example");
const deltafold = findGuidePackage("deltafold");

describe("upgradeGuide", () => {
	it("renders the guide of the route a policy picks", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		const guide = Result.getOrThrow(
			upgradeGuide(example, { from: "1.0.0", to: "2.0.0", policy: "prefer-shortcuts" }),
		);

		expect(guide.route).toBe("1.0.0>[1-to-2]>2.0.0");
		expect(guide.direction).toBe("upgrade");
		expect(guide.actions).toEqual([
			'In app.json, rename "retries" to "maxRetries"',
			'In app.json, rename "timeout" to "requestTimeout"',
		]);
		expect(guide.markdown).toContain("# Upgrade @acme/widgets from 1.0.0 to 2.0.0");
		expect(guide.command).toBeUndefined();
	});

	it("fails when several routes connect the versions and no policy picks one", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		const result = upgradeGuide(example, { from: "1.0.0", to: "2.0.0" });

		expect(Result.isFailure(result) && result.failure._tag).toBe("deltafold/AmbiguousRoute");
	});

	it("suggests the deltafold command for deltafold's own history", () => {
		if (deltafold === undefined) throw new Error("The deltafold package is missing.");

		const guide = Result.getOrThrow(upgradeGuide(deltafold, { from: "0.0.0", to: "0.0.0" }));

		expect(guide.command).toBe("npx @deltafold/cli self guide --from 0.0.0 --to 0.0.0");
	});
});
