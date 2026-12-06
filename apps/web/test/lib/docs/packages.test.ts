import { describe, expect, it } from "vite-plus/test";

import { docsPackages, expandRest } from "@/lib/docs/packages";
import cli from "../../../../../packages/cli/package.json" with { type: "json" };

describe("docsPackages", () => {
	it("lists the docs packages in sidebar order with their manifest names", () => {
		expect(docsPackages.map((pkg) => [pkg.folder, pkg.name])).toEqual([
			["deltafold", "deltafold"],
			["release", "@deltafold/release"],
			["typescript", "@deltafold/typescript"],
			["cli", "@deltafold/cli"],
		]);
	});

	it("takes each description from the package manifest", () => {
		expect(docsPackages.find((pkg) => pkg.folder === "cli")?.description).toBe(cli.description);
	});
});

describe("expandRest", () => {
	it("puts unlisted folders where `...` is, alphabetically", () => {
		expect(expandRest(["b", "..."], ["d", "b", "c"])).toEqual(["b", "c", "d"]);
	});

	it("keeps the listed order when there is no `...`", () => {
		expect(expandRest(["b", "a"], ["a", "b", "c"])).toEqual(["b", "a"]);
	});
});
