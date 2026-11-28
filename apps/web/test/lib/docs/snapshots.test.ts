import { loader } from "fumadocs-core/source";
import type { MetaData, PageData, StaticSource, VirtualFile } from "fumadocs-core/source";
import { getLayoutTabs } from "fumadocs-ui/layouts/shared";
import { describe, expect, it } from "vite-plus/test";

import { mountSnapshots } from "@/lib/docs/snapshots";
import { packageTab } from "@/lib/docs/versions";

type Config = { pageData: PageData; metaData: MetaData };

const page = (path: string, title: string): VirtualFile<Config> => ({
	type: "page",
	path,
	data: { title },
});
const meta = (path: string, data: MetaData): VirtualFile<Config> => ({ type: "meta", path, data });

const docs: StaticSource<Config> = {
	files: [
		meta("(general)/meta.json", { title: "General", root: true }),
		page("(general)/index.mdx", "Introduction"),
		meta("packages/deltafold/meta.json", {
			title: "deltafold",
			root: true,
			pages: ["...", "changelog"],
		}),
		page("packages/deltafold/changelog.mdx", "Changelog"),
		meta("packages/deltafold/versions/meta.json", { pages: ["next", "..."] }),
		meta("packages/deltafold/versions/next/meta.json", {
			title: "next",
			root: "version",
			pages: ["...", "[Changelog](/docs/packages/deltafold/changelog)"],
		}),
		page("packages/deltafold/versions/next/index.mdx", "Overview"),
		page("packages/deltafold/versions/next/api/index.mdx", "API"),
		meta("packages/release/meta.json", { title: "@deltafold/release", root: true }),
		meta("packages/release/versions/meta.json", { pages: ["next", "..."] }),
		meta("packages/release/versions/next/meta.json", { title: "next", root: "version" }),
		page("packages/release/versions/next/index.mdx", "Overview"),
	],
};

const snapshots: StaticSource<Config> = {
	files: [
		meta("deltafold/0.2.2/meta.json", { title: "0.2.2", root: "version" }),
		page("deltafold/0.2.2/index.mdx", "Overview"),
		page("deltafold/0.2.2/api/index.mdx", "API"),
		meta("release/0.0.1/meta.json", { title: "0.0.1", root: "version" }),
		page("release/0.0.1/index.mdx", "Overview"),
	],
};

const source = loader({
	source: { docs, snapshots: mountSnapshots(snapshots) },
	baseUrl: "/docs",
});

describe("mountSnapshots", () => {
	it("serves snapshots beside the next track", () => {
		expect(
			source
				.getPages()
				.map((entry) => entry.url)
				.toSorted(),
		).toEqual(
			[
				"/docs",
				"/docs/packages/deltafold/changelog",
				"/docs/packages/deltafold/versions/next",
				"/docs/packages/deltafold/versions/next/api",
				"/docs/packages/deltafold/versions/0.2.2",
				"/docs/packages/deltafold/versions/0.2.2/api",
				"/docs/packages/release/versions/next",
				"/docs/packages/release/versions/0.0.1",
			].toSorted(),
		);
	});

	it("keeps sections and versions as two kinds of root folder, packages opening their latest release", () => {
		const tabs = getLayoutTabs(source.getPageTree(), { transform: packageTab });

		expect(tabs.map((tab) => [tab.title, tab.$folder?.root, tab.url])).toEqual([
			["General", true, "/docs"],
			["deltafold", true, "/docs/packages/deltafold/versions/0.2.2"],
			["next", "version", "/docs/packages/deltafold/versions/next"],
			["0.2.2", "version", "/docs/packages/deltafold/versions/0.2.2"],
			["@deltafold/release", true, "/docs/packages/release/versions/0.0.1"],
			["next", "version", "/docs/packages/release/versions/next"],
			["0.0.1", "version", "/docs/packages/release/versions/0.0.1"],
		]);
	});

	it("rejects a snapshot file outside a version folder", () => {
		expect(() => mountSnapshots({ files: [page("deltafold/index.mdx", "deltafold")] })).toThrow(
			'Snapshot file "deltafold/index.mdx" must sit under <pkg>/<version>/.',
		);
	});
});
