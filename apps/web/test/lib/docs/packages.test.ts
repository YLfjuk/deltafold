import { describe, expect, it } from "vite-plus/test";

import cli from "@deltafold/cli/package.json" with { type: "json" };
import { docsPackages, sidebarOrder } from "@/lib/docs/packages";
import web from "../../../package.json" with { type: "json" };

describe("docsPackages", () => {
	it("lists the docs packages in sidebar order with their manifest names", () => {
		expect(docsPackages.map((pkg) => [pkg.folder, pkg.name])).toEqual([
			["deltafold", "deltafold"],
			["release", "@deltafold/release"],
			["tsmod", "@deltafold/tsmod"],
			["typescript", "@deltafold/typescript"],
			["cli", "@deltafold/cli"],
		]);
	});

	// Turbo then reruns the web checks when a documented package's manifest changes.
	it("depends on every documented package", () => {
		const dependencies = { ...web.dependencies, ...web.devDependencies };

		expect(docsPackages.filter((pkg) => !(pkg.name in dependencies))).toEqual([]);
	});

	it("takes each description from the package manifest", () => {
		expect(docsPackages.find((pkg) => pkg.folder === "cli")?.description).toBe(cli.description);
	});
});

describe("sidebarOrder", () => {
	it("puts unlisted folders where `...` is, alphabetically", () => {
		expect(sidebarOrder(["b", "..."], ["d", "b", "c"])).toEqual(["b", "c", "d"]);
	});

	it("puts them in reverse where `z...a` is", () => {
		expect(sidebarOrder(["z...a"], ["b", "c"])).toEqual(["c", "b"]);
	});

	it("keeps the listed order when there is no `...`", () => {
		expect(sidebarOrder(["b", "a"], ["a", "b", "c"])).toEqual(["b", "a"]);
	});

	it("leaves out `!name` folders and skips entries that name no folder", () => {
		expect(sidebarOrder(["[Home](/)", "---Packages---", "...", "!c"], ["a", "b", "c"])).toEqual(
			["a", "b"],
		);
	});
});
