import { DeclarationReflection, ReflectionKind } from "typedoc";
import { describe, expect, it } from "vite-plus/test";

import type { Entry, Package } from "../src/packages.ts";
import type { RenderOptions } from "../src/render.ts";
import { renderPackage } from "../src/render.ts";
import type { Conversion } from "../src/typedoc.ts";

const entry = (subpath: string): Entry => ({
	subpath,
	specifier: subpath === "." ? "@acme/widgets" : `@acme/widgets/${subpath.slice(2)}`,
	source: "src/index.ts",
});

/** Renders a package whose entry points export nothing. */
const render = (subpaths: ReadonlyArray<string>, options?: RenderOptions) => {
	const entries = subpaths.map(entry);
	const pkg: Package = {
		id: "widgets",
		name: "@acme/widgets",
		description: undefined,
		dir: "/repo/packages/widgets",
		entries,
	};
	const conversion: Conversion = {
		modules: entries.map((module) => ({
			entry: module,
			reflection: new DeclarationReflection(module.specifier, ReflectionKind.Module),
			comment: undefined,
		})),
		declarationOf: () => undefined,
		warnings: [],
	};

	return renderPackage(pkg, conversion, options);
};

const paths = (pages: ReturnType<typeof render>) => pages.map((page) => page.path);

const meta = (pages: ReturnType<typeof render>): unknown =>
	JSON.parse(pages.find((page) => page.path === "meta.json")?.contents ?? "null");

describe("renderPackage", () => {
	it("writes flat paths with no package directory", () => {
		expect(paths(render([".", "./changelog", "./a", "./a/b"]))).toStrictEqual([
			"meta.json",
			"index.mdx",
			"changelog.mdx",
			"a/index.mdx",
			"a/b.mdx",
		]);
	});

	it("lists the pages of a package with several entry points, index first", () => {
		expect(meta(render(["./changelog", "."]))).toStrictEqual({
			title: "API Reference",
			defaultOpen: true,
			pages: ["index", "changelog"],
		});
	});

	it("gives a package with one entry point a meta.json without pages", () => {
		expect(meta(render(["."]))).toStrictEqual({ title: "API Reference" });
		expect(paths(render(["./only"]))).toStrictEqual(["meta.json", "index.mdx"]);
	});

	it("takes the meta.json title from the options", () => {
		expect(meta(render(["."], { title: "Reference" }))).toStrictEqual({ title: "Reference" });
	});

	it("titles each page with its import specifier", () => {
		const page = render([".", "./changelog"]).find((file) => file.path === "changelog.mdx");

		expect(page?.contents).toMatch(/^---\ntitle: "@acme\/widgets\/changelog"\n/);
	});
});
