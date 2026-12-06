import type * as PageTree from "fumadocs-core/page-tree";
import { loader } from "fumadocs-core/source";
import type { MetaData, PageData, StaticSource, VirtualFile } from "fumadocs-core/source";
import { describe, expect, it } from "vite-plus/test";

import { documentedPackages, mountApi, shortApiLabels } from "@/lib/docs/api";

type Config = { pageData: PageData; metaData: MetaData };

const page = (path: string, title: string): VirtualFile<Config> => ({
	type: "page",
	path,
	data: { title },
});
const meta = (path: string, data: MetaData): VirtualFile<Config> => ({ type: "meta", path, data });

const docs: StaticSource<Config> = {
	files: [
		meta("packages/deltafold/meta.json", { title: "deltafold", root: true }),
		meta("packages/deltafold/versions/next/meta.json", { title: "next", root: "version" }),
		page("packages/deltafold/versions/next/index.mdx", "Overview"),
	],
};

const api: StaticSource<Config> = {
	files: [
		meta("deltafold/meta.json", { title: "API Reference", pages: ["index", "changelog"] }),
		page("deltafold/index.mdx", "deltafold"),
		page("deltafold/changelog.mdx", "deltafold/changelog"),
		meta("release/meta.json", { title: "API Reference" }),
		page("release/index.mdx", "@deltafold/release"),
	],
};

const source = loader({
	source: { docs, api: mountApi(api, documentedPackages(docs)) },
	baseUrl: "/docs",
	plugins: [shortApiLabels],
});

function pageNames(node: PageTree.Root | PageTree.Folder): PageTree.Item["name"][] {
	return node.children.flatMap((child) => {
		if (child.type === "page") return [child.name];

		return child.type === "folder" ? pageNames(child) : [];
	});
}

describe("mountApi", () => {
	it("mounts the API pages of documented packages under their next docs", () => {
		expect(
			source
				.getPages()
				.map((entry) => entry.url)
				.toSorted(),
		).toEqual([
			"/docs/packages/deltafold/versions/next",
			"/docs/packages/deltafold/versions/next/api",
			"/docs/packages/deltafold/versions/next/api/changelog",
		]);
	});

	it("names API pages by entry point and keeps the import specifier as the title", () => {
		expect(pageNames(source.getPageTree())).toEqual(["Overview", "index", "changelog"]);
		expect(
			source.getPage(["packages", "deltafold", "versions", "next", "api"])?.data.title,
		).toBe("deltafold");
	});
});
