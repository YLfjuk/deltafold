import type * as PageTree from "fumadocs-core/page-tree";
import { describe, expect, it } from "vite-plus/test";

import { latestVersionUrls, versionNotice } from "@/lib/docs/versions";

const versions = "/docs/packages/deltafold/versions";

const urls = [
	"/docs",
	`${versions}/next`,
	`${versions}/next/history`,
	`${versions}/next/new-page`,
	`${versions}/0.9.0`,
	`${versions}/0.10.0`,
	`${versions}/0.10.0/history`,
	`${versions}/1.0.0-beta.1`,
	"/docs/packages/release/versions/2.0.0",
];

describe("versionNotice", () => {
	it("links a next page to the same page in the newest stable version", () => {
		expect(versionNotice(urls, `${versions}/next/history`)).toEqual({
			version: "next",
			latest: { version: "0.10.0", url: `${versions}/0.10.0/history` },
		});
	});

	it("links an older version to the same page in the newest stable version", () => {
		expect(versionNotice(urls, `${versions}/0.9.0`)).toEqual({
			version: "0.9.0",
			latest: { version: "0.10.0", url: `${versions}/0.10.0` },
		});
		expect(versionNotice(urls, `${versions}/1.0.0-beta.1`)?.latest?.version).toBe("0.10.0");
	});

	it("falls back to the version's first page when the newest version lacks the page", () => {
		expect(versionNotice(urls, `${versions}/next/new-page`)?.latest).toEqual({
			version: "0.10.0",
			url: `${versions}/0.10.0`,
		});
	});

	it("uses the newest prerelease when nothing stable is published", () => {
		expect(
			versionNotice([`${versions}/1.0.0-rc.2`, `${versions}/1.0.0-rc.10`], `${versions}/next`)
				?.latest,
		).toEqual({ version: "1.0.0-rc.10", url: `${versions}/1.0.0-rc.10` });
	});

	it("marks next as unreleased before a first release, without a link", () => {
		expect(versionNotice([`${versions}/next`], `${versions}/next`)).toEqual({
			version: "next",
			latest: undefined,
		});
	});

	it("returns nothing on the newest version or outside version folders", () => {
		expect(versionNotice(urls, `${versions}/0.10.0/history`)).toBeUndefined();
		expect(versionNotice(urls, "/docs")).toBeUndefined();
	});
});

function folder(name: string, pageUrls: ReadonlyArray<string>): PageTree.Folder {
	return {
		type: "folder",
		name,
		children: pageUrls.map((url) => ({ type: "page", name: url, url })),
	};
}

describe("latestVersionUrls", () => {
	it("returns each package's newest published version and skips packages with only next", () => {
		const tree: PageTree.Root = {
			name: "Docs",
			children: [
				folder("General", ["/docs"]),
				folder("deltafold", [
					`${versions}/next`,
					`${versions}/0.9.0`,
					`${versions}/0.10.0`,
					`${versions}/0.10.0/history`,
					`${versions}/1.0.0-beta.1`,
				]),
				folder("release", ["/docs/packages/release/versions/next"]),
			],
		};

		expect(latestVersionUrls(tree)).toEqual(new Set([`${versions}/0.10.0`]));
	});
});
