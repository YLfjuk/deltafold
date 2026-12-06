import type * as PageTree from "fumadocs-core/page-tree";
import { describe, expect, it } from "vite-plus/test";

import { isNextPage, latestRelease, latestVersionUrls } from "@/lib/docs/versions";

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

describe("isNextPage", () => {
	it("matches a package's next docs and nothing else", () => {
		expect(isNextPage(`${versions}/next`)).toBe(true);
		expect(isNextPage(`${versions}/next/history`)).toBe(true);
		expect(isNextPage(`${versions}/0.10.0`)).toBe(false);
		expect(isNextPage(`${versions}/nextish`)).toBe(false);
		expect(isNextPage("/docs")).toBe(false);
	});
});

describe("latestRelease", () => {
	it("links a next page to the same page in the newest stable version", () => {
		expect(latestRelease(urls, `${versions}/next/history`)).toEqual({
			version: "0.10.0",
			url: `${versions}/0.10.0/history`,
		});
	});

	it("falls back to the version's first page when the page is new in next", () => {
		expect(latestRelease(urls, `${versions}/next/new-page`)).toEqual({
			version: "0.10.0",
			url: `${versions}/0.10.0`,
		});
	});

	it("uses the newest prerelease when nothing stable is published", () => {
		expect(
			latestRelease(
				[`${versions}/1.0.0-rc.2`, `${versions}/1.0.0-rc.10`],
				`${versions}/next`,
			),
		).toEqual({
			version: "1.0.0-rc.10",
			url: `${versions}/1.0.0-rc.10`,
		});
	});

	it("returns nothing outside next or before a first release", () => {
		expect(latestRelease(urls, `${versions}/0.10.0`)).toBeUndefined();
		expect(latestRelease(urls, "/docs")).toBeUndefined();
		expect(latestRelease([`${versions}/next`], `${versions}/next`)).toBeUndefined();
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
