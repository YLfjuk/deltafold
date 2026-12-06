import { Result } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { findGuidePackage, upgradeGuide } from "@/features/upgrade-guide";
import { routeChoices } from "@/features/upgrade-guide/guide";

const example = findGuidePackage("example");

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
	});

	it("fails when several routes connect the versions and no policy picks one", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		const result = upgradeGuide(example, { from: "1.0.0", to: "2.0.0" });

		expect(Result.isFailure(result) && result.failure._tag).toBe("deltafold/AmbiguousRoute");
	});

	it("renders the route a request selects, ahead of its policy", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		const [route] = routeChoices(example, "1.0.0", "2.0.0").filter(
			(id) => id !== "1.0.0>[1-to-2]>2.0.0",
		);

		if (route === undefined) throw new Error("The example has no route without the shortcut.");

		const guide = Result.getOrThrow(
			upgradeGuide(example, {
				from: "1.0.0",
				to: "2.0.0",
				policy: "prefer-shortcuts",
				route,
			}),
		);

		expect(guide.route).toBe(route);
	});
});

describe("routeChoices", () => {
	it("lists every route when several connect the versions", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		expect(routeChoices(example, "1.0.0", "2.0.0")).toHaveLength(2);
	});

	it("lists nothing when one route connects the versions", () => {
		if (example === undefined) throw new Error("The example package is missing.");

		expect(routeChoices(example, "1.0.0", "1.2.0")).toEqual([]);
	});
});
