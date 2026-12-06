import { defaultParseSearch } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { parseSelection, selectionInput } from "@/features/upgrade-guide";

describe("parseSelection", () => {
	it("defaults to the first package and its oldest and newest versions", () => {
		const { entry, selection, notices } = parseSelection({});

		expect(entry.id).toBe("deltafold");
		expect(selection).toEqual({
			package: "deltafold",
			from: entry.package.history.versions[0]?.id,
			to: entry.package.history.versions.at(-1)?.id,
		});
		expect(notices).toEqual([]);
	});

	it("keeps known values", () => {
		const parsed = parseSelection({
			package: "example",
			from: "1.2.0",
			to: "1.0.0",
			policy: "fewest-actions",
			route: "any",
		});

		expect(parsed.selection).toEqual({
			package: "example",
			from: "1.2.0",
			to: "1.0.0",
			policy: "fewest-actions",
			route: "any",
		});
		expect(parsed.notices).toEqual([]);
	});

	it("replaces each unknown value with its default and reports it", () => {
		const parsed = parseSelection({
			package: "example",
			from: "9.9.9",
			to: "2.0.0",
			policy: "fastest",
		});

		expect(parsed.selection).toEqual({ package: "example", from: "1.0.0", to: "2.0.0" });
		expect(parsed.notices).toEqual([
			'@acme/widgets has no version "9.9.9". Showing 1.0.0 instead.',
			'Unknown route policy "fastest". Showing no policy.',
		]);
	});

	it("falls back to the first package when the package is unknown", () => {
		const parsed = parseSelection({ package: "nope" });

		expect(parsed.selection.package).toBe("deltafold");
		expect(parsed.notices).toEqual(['Unknown package "nope". Showing deltafold.']);
	});
});

describe("selectionInput", () => {
	it("reports values that the router decodes from JSON", () => {
		const search = defaultParseSearch(
			"?package=example&from=1.0.0&from=1.2.0&to=2.0.0&policy=false",
		);
		const parsed = parseSelection(selectionInput(search));

		expect(parsed.selection).toEqual({ package: "example", from: "1.0.0", to: "2.0.0" });
		expect(parsed.notices).toEqual([
			'@acme/widgets has no version "["1.0.0","1.2.0"]". Showing 1.0.0 instead.',
			'Unknown route policy "false". Showing no policy.',
		]);
	});

	it("drops search params that are not selection values", () => {
		expect(selectionInput(defaultParseSearch("?from=1.0.0&utm_source=x"))).toEqual({
			from: "1.0.0",
		});
	});
});
