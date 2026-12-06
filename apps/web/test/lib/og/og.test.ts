import { describe, expect, it } from "vite-plus/test";

import type { OgBlogPost, OgDocsPage } from "@/lib/og";
import {
	blogPostImageUrl,
	OG_CACHE_CONTROL,
	ogNotFound,
	renderOgCard,
	resolveDocsOgCard,
	resolveSiteOgCard,
	siteOgImage,
} from "@/lib/og";

const samplePost: OgBlogPost = {
	slug: "introducing-deltafold",
	title: "Introducing deltafold",
	description: "A library for version histories you can run, and the site that documents it.",
	date: "2026-11-28",
	author: "YLfjuk",
};

const docsPages = new Map<string, OgDocsPage>([
	[
		"",
		{
			slugs: [],
			url: "/docs",
			title: "Introduction",
			description: "Model a package's version history and plan migrations between versions.",
		},
	],
	[
		"concepts/history",
		{
			slugs: ["concepts", "history"],
			url: "/docs/concepts/history",
			title: "Version history",
			description: "Versions, changes, and the migrations that connect them.",
		},
	],
	[
		"packages/deltafold/versions/0.2.2",
		{
			slugs: ["packages", "deltafold", "versions", "0.2.2"],
			url: "/docs/packages/deltafold/versions/0.2.2",
			title: "Overview",
			description:
				"Declarations, planning, handlers, interactions, observers, and executors.",
		},
	],
	[
		"packages/release/versions/next",
		{
			slugs: ["packages", "release", "versions", "next"],
			url: "/docs/packages/release/versions/next",
			title: "Overview",
			description: "Plan workspace version bumps and release groups.",
		},
	],
	[
		"packages/deltafold/versions/next/api/changelog",
		{
			slugs: ["packages", "deltafold", "versions", "next", "api", "changelog"],
			url: "/docs/packages/deltafold/versions/next/api/changelog",
			title: "deltafold/changelog",
			description: "Render release notes and upgrade guides from a history.",
		},
	],
	[
		"packages/deltafold/changelog",
		{
			slugs: ["packages", "deltafold", "changelog"],
			url: "/docs/packages/deltafold/changelog",
			title: "Changelog",
			description: "Changes in each published version of deltafold.",
		},
	],
]);

function getBlogPost(slug: string): OgBlogPost | undefined {
	return slug === samplePost.slug ? samplePost : undefined;
}

function getDocsPage(slugs: string[]): OgDocsPage | undefined {
	return docsPages.get(slugs.join("/"));
}

async function expectValidWebpResponse(response: Response) {
	expect(response.status).toBe(200);
	expect(response.headers.get("Content-Type")).toBe("image/webp");
	expect(response.headers.get("Cache-Control")).toBe(OG_CACHE_CONTROL);

	const bytes = new Uint8Array(await response.arrayBuffer());
	const header = new TextDecoder().decode(bytes.subarray(0, 12));

	expect(bytes.byteLength).toBeGreaterThan(1000);
	expect(header.slice(0, 4)).toBe("RIFF");
	expect(header.slice(8, 12)).toBe("WEBP");
}

describe("site OG routes", () => {
	it.each([
		["home", siteOgImage.home.replace(/^\/og\//, ""), "/"],
		["blog index", siteOgImage.blog.replace(/^\/og\//, ""), "/blog"],
		[
			"blog post",
			blogPostImageUrl(samplePost.slug).replace(/^\/og\//, ""),
			`/blog/${samplePost.slug}`,
		],
		["changelog", siteOgImage.changelog.replace(/^\/og\//, ""), "/changelog"],
		["upgrade", siteOgImage.upgrade.replace(/^\/og\//, ""), "/upgrade"],
		["playground", siteOgImage.playground.replace(/^\/og\//, ""), "/playground"],
	])("renders a valid 1200x630 WebP card for %s", async (_name, splat, expectedFooterPath) => {
		const card = resolveSiteOgCard(splat, getBlogPost);

		expect(card).toBeDefined();
		expect(card?.footerPath).toBe(expectedFooterPath);

		if (card === undefined) return;

		await expectValidWebpResponse(renderOgCard(card));
	});

	it("includes formatted date and author context on blog post cards", () => {
		const card = resolveSiteOgCard(`blog/${samplePost.slug}/image.webp`, getBlogPost);

		expect(card?.eyebrow).toEqual({
			primary: "November 28, 2026",
			secondary: "By YLfjuk",
		});
		expect(card?.title).toBe(samplePost.title);
	});

	it.each([
		undefined,
		"",
		"other.webp",
		"image.png",
		"/image.webp",
		"blog//image.webp",
		"blog/image.png",
		"blog/missing-post/image.webp",
		`blog/${samplePost.slug}/wrong.webp`,
		"changelog/extra/image.webp",
		"unknown/image.webp",
	])("returns 404 for non-canonical site OG splat %s", (splat) => {
		const card = resolveSiteOgCard(splat, getBlogPost);
		const response = card === undefined ? ogNotFound() : renderOgCard(card);

		expect(card).toBeUndefined();
		expect(response.status).toBe(404);
	});
});

describe("docs OG routes", () => {
	it.each([
		["general docs root", "image.webp", [{ label: "Docs", tone: "indigo" }]],
		[
			"concepts page",
			"concepts/history/image.webp",
			[
				{ label: "Docs", tone: "indigo" },
				{ label: "Concepts", tone: "amber" },
			],
		],
		[
			"released package docs",
			"packages/deltafold/versions/0.2.2/image.webp",
			[
				{ label: "deltafold", tone: "package" },
				{ label: "0.2.2", tone: "released" },
			],
		],
		[
			"next package docs",
			"packages/release/versions/next/image.webp",
			[
				{ label: "@deltafold/release", tone: "package" },
				{ label: "next", tone: "next" },
			],
		],
		[
			"API reference page",
			"packages/deltafold/versions/next/api/changelog/image.webp",
			[
				{ label: "deltafold", tone: "package" },
				{ label: "next", tone: "next" },
				{ label: "API Reference", tone: "api" },
			],
		],
		[
			"package changelog",
			"packages/deltafold/changelog/image.webp",
			[
				{ label: "deltafold", tone: "package" },
				{ label: "Changelog", tone: "amber" },
			],
		],
	])("renders a valid WebP card with hierarchy badges for %s", async (_name, splat, badges) => {
		const card = resolveDocsOgCard(splat, getDocsPage);

		expect(card).toBeDefined();
		expect(card?.badges).toEqual(badges);

		if (card === undefined) return;

		await expectValidWebpResponse(renderOgCard(card));
	});

	it.each([
		undefined,
		"",
		"other.webp",
		"image.png",
		"//image.webp",
		"packages/deltafold/versions/0.2.2/card.webp",
		"packages/deltafold/versions/9.9.9/image.webp",
		"packages/deltafold//changelog/image.webp",
		"missing/image.webp",
	])("returns 404 for non-canonical or unknown docs OG splat %s", (splat) => {
		const card = resolveDocsOgCard(splat, getDocsPage);
		const response = card === undefined ? ogNotFound() : renderOgCard(card);

		expect(card).toBeUndefined();
		expect(response.status).toBe(404);
	});
});
