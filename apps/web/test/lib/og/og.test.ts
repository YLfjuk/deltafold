import { createRouter } from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { createElement } from "react";

// Tests run without the Varlock and Fumadocs MDX Vite plugins.
vi.mock("varlock/env", () => ({
	ENV: { VITE_DEPLOY_ENV: "production", VITE_SITE_URL: "https://deltafold.localhost" },
}));
vi.mock("fumadocs-mdx/macro", () => ({
	defineCollections: () => ({ client: () => ({}), toFumadocsSource: () => ({ files: [] }) }),
	defineDocs: () => ({ client: () => ({}), toFumadocsSource: () => ({ files: [] }) }),
}));

import type { BlogPostOgSummary } from "@/lib/blog/og";
import { blogPostOgCard } from "@/lib/blog/og";
import type { DocsOgPage } from "@/lib/docs/og";
import { docsOgCard } from "@/lib/docs/og";
import { getPageImageUrl } from "@/lib/docs/urls";
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, ogImageUrl } from "@/lib/og";
import { OgCard } from "@/lib/og/card";
import {
	indexRouteOg,
	OG_CACHE_CONTROL,
	parseOgImageSplat,
	renderOgCard,
	resolveRouteOg,
	serveDocsOg,
	serveSiteOg,
} from "@/lib/og/server";

import cardCss from "@/lib/og/card.css?raw";

const { routeTree } = await import("@/routeTree.gen");

const samplePost: BlogPostOgSummary = {
	url: "/blog/introducing-deltafold",
	title: "Introducing deltafold",
	description: "A library for version histories you can run, and the site that documents it.",
	date: "2026-11-28",
	author: "YLfjuk",
};

const docsPages: ReadonlyArray<readonly [string, DocsOgPage, ReadonlyArray<object>]> = [
	[
		"general docs root",
		{
			slugs: [],
			url: "/docs",
			title: "Introduction",
			description: "Model a package's version history and plan migrations between versions.",
		},
		[{ label: "Docs", tone: "indigo" }],
	],
	[
		"concepts page",
		{
			slugs: ["concepts", "history"],
			url: "/docs/concepts/history",
			title: "Version history",
			description: "Versions, changes, and the migrations that connect them.",
		},
		[
			{ label: "Docs", tone: "indigo" },
			{ label: "Concepts", tone: "amber" },
		],
	],
	[
		"released package docs",
		{
			slugs: ["packages", "deltafold", "versions", "0.2.2"],
			url: "/docs/packages/deltafold/versions/0.2.2",
			title: "Overview",
			description:
				"Declarations, planning, handlers, interactions, observers, and executors.",
		},
		[
			{ label: "deltafold", tone: "package" },
			{ label: "0.2.2", tone: "released" },
		],
	],
	[
		"next package docs",
		{
			slugs: ["packages", "release", "versions", "next"],
			url: "/docs/packages/release/versions/next",
			title: "Overview",
			description: "Plan workspace version bumps and release groups.",
		},
		[
			{ label: "@deltafold/release", tone: "package" },
			{ label: "next", tone: "next" },
		],
	],
	[
		"API reference page",
		{
			slugs: ["packages", "deltafold", "versions", "next", "api", "changelog"],
			url: "/docs/packages/deltafold/versions/next/api/changelog",
			title: "deltafold/changelog",
			description: "Render release notes and upgrade guides from a history.",
		},
		[
			{ label: "deltafold", tone: "package" },
			{ label: "next", tone: "next" },
			{ label: "API Reference", tone: "api" },
		],
	],
	[
		"package changelog",
		{
			slugs: ["packages", "deltafold", "changelog"],
			url: "/docs/packages/deltafold/changelog",
			title: "Changelog",
			description: "Changes in each published version of deltafold.",
		},
		[
			{ label: "deltafold", tone: "package" },
			{ label: "Changelog", tone: "amber" },
		],
	],
];

const docsByKey = new Map(docsPages.map(([, page]) => [page.slugs.join("/"), page]));

/** Reads pixel dimensions from a WebP RIFF container (VP8, VP8L, or VP8X chunk). */
function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const chunk = new TextDecoder().decode(bytes.subarray(12, 16));

	if (chunk === "VP8X") {
		const width =
			1 + (view.getUint8(24) | (view.getUint8(25) << 8) | (view.getUint8(26) << 16));
		const height =
			1 + (view.getUint8(27) | (view.getUint8(28) << 8) | (view.getUint8(29) << 16));
		return { width, height };
	}

	if (chunk === "VP8 ") {
		const width = view.getUint16(26, true) & 0x3fff;
		const height = view.getUint16(28, true) & 0x3fff;
		return { width, height };
	}

	if (chunk === "VP8L") {
		const bits = view.getUint32(21, true);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}

	throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

async function expectValidWebpResponse(response: Response): Promise<Uint8Array> {
	expect(response.status).toBe(200);
	expect(response.headers.get("Content-Type")).toBe(OG_IMAGE_CONTENT_TYPE);
	expect(response.headers.get("Cache-Control")).toBe(OG_CACHE_CONTROL);

	const bytes = new Uint8Array(await response.arrayBuffer());
	const header = new TextDecoder().decode(bytes.subarray(0, 12));

	expect(bytes.byteLength).toBeGreaterThan(1000);
	expect(header.slice(0, 4)).toBe("RIFF");
	expect(header.slice(8, 12)).toBe("WEBP");
	expect(readWebpDimensions(bytes)).toEqual({
		width: OG_IMAGE_WIDTH,
		height: OG_IMAGE_HEIGHT,
	});

	return bytes;
}

function callDocsOg(urlPath: string, splat: string | undefined) {
	return serveDocsOg({
		request: new Request(`https://deltafold.localhost${urlPath}`),
		splat,
		resolveDocsPage: (slugs) => {
			const page = docsByKey.get(slugs.join("/"));
			return page === undefined ? undefined : docsOgCard(page);
		},
	});
}

describe("OG card stylesheet and URL helpers", () => {
	it("loads card.css with real rules under Vitest", () => {
		expect(cardCss.length).toBeGreaterThan(100);
		expect(cardCss).toContain('[data-og="root"]');
	});

	it.each([
		["/", "/og/image.webp"],
		["/blog", "/og/blog/image.webp"],
		["/blog/", "/og/blog/image.webp"],
		["/blog/introducing-deltafold", "/og/blog/introducing-deltafold/image.webp"],
		["/changelog", "/og/changelog/image.webp"],
		["/upgrade", "/og/upgrade/image.webp"],
		["/playground", "/og/playground/image.webp"],
	])("maps %s to canonical OG URL %s", (path, expected) => {
		expect(ogImageUrl(path)).toBe(expected);
	});

	it("shares the canonical URL builder with docs getPageImageUrl", () => {
		expect(getPageImageUrl({ url: "/docs" }).url).toBe("/og/docs/image.webp");
		expect(getPageImageUrl({ url: "/docs/packages/deltafold/versions/0.2.2" }).url).toBe(
			"/og/docs/packages/deltafold/versions/0.2.2/image.webp",
		);
	});

	it.each([
		undefined,
		"",
		"other.webp",
		"image.png",
		"/image.webp",
		"//image.webp",
		"blog//image.webp",
		"blog/image.png",
		"blog/introducing-deltafold/wrong.webp",
		"packages/deltafold//changelog/image.webp",
	])("rejects non-canonical splat %s", (splat) => {
		expect(parseOgImageSplat(splat)).toBeUndefined();
	});
});

describe("real route tree OG integration", () => {
	const router = createRouter({ routeTree });
	const staticCards = indexRouteOg(router.routesByPath);

	it.each([
		["home", "/"],
		["blog index", "/blog"],
		["changelog", "/changelog"],
		["upgrade", "/upgrade"],
		["playground", "/playground"],
	])("wires staticData.og and head() og:image consistently for %s", async (_name, path) => {
		const canonicalPath = ogImageUrl(path);
		const splat = canonicalPath.replace(/^\/og\//, "");
		const routeEntry = Object.entries(router.routesByPath).find(
			([routePath]) => routePath === path || routePath === `${path}/`,
		);
		const route = routeEntry?.[1];

		expect(route).toBeDefined();

		const headFn =
			route !== undefined &&
			typeof route === "object" &&
			"options" in route &&
			typeof route.options === "object" &&
			route.options !== null &&
			"head" in route.options &&
			typeof route.options.head === "function"
				? route.options.head
				: undefined;

		expect(headFn).toBeDefined();

		const headResult:
			| { meta?: ReadonlyArray<Record<string, unknown> | undefined> }
			| undefined = await headFn?.({
			match: { fullPath: path },
			matches: [],
			params: {},
			loaderData: undefined,
		});
		const ogImageMeta = headResult?.meta?.find(
			(tag) => tag !== undefined && tag.property === "og:image",
		);

		expect(ogImageMeta?.content).toBe(`https://deltafold.localhost${canonicalPath}`);

		const response = serveSiteOg({
			request: new Request(`https://deltafold.localhost${canonicalPath}`),
			splat,
			staticCards,
			blogRoute: "/blog",
			resolveBlogPost: () => undefined,
		});

		await expectValidWebpResponse(response);
	});

	it("renders distinct WebP images for different cards", async () => {
		const homeCard = resolveRouteOg(staticCards, []);
		const playgroundCard = resolveRouteOg(staticCards, ["playground"]);
		const postCard = blogPostOgCard(samplePost);

		expect(homeCard).toBeDefined();
		expect(playgroundCard).toBeDefined();

		if (homeCard === undefined || playgroundCard === undefined) return;

		const [homeBytes, playgroundBytes, postBytes] = await Promise.all([
			expectValidWebpResponse(renderOgCard(homeCard)),
			expectValidWebpResponse(renderOgCard(playgroundCard)),
			expectValidWebpResponse(renderOgCard(postCard)),
		]);

		expect(Buffer.compare(homeBytes, playgroundBytes)).not.toBe(0);
		expect(Buffer.compare(homeBytes, postBytes)).not.toBe(0);
		expect(Buffer.compare(playgroundBytes, postBytes)).not.toBe(0);
	});

	it("preserves long identifiers after a short prefix instead of collapsing to the prefix", () => {
		const longIdentifier =
			"SuperLongQualifiedMigrationPlanExecutorIdentifierNameThatExceedsTheCardTitleLimit";
		const html = renderToStaticMarkup(
			createElement(OgCard, {
				card: {
					title: `API ${longIdentifier}`,
					description:
						"Normal prose description with several words that exceeds the card description budget so word-boundary clamping still avoids cutting a trailing word in half when enough text precedes the last space.",
					badges: [],
					footerPath: "/docs/api",
					footerLabel: "deltafold docs",
					footerTone: "lower",
				},
			}),
		);
		const titleMatch = /<h1[^>]*><span>([^<]+)<\/span><\/h1>/.exec(html);
		const descriptionMatch = /<p[^>]*>([^<]+)<\/p>/.exec(html);

		expect(titleMatch?.[1]).toBe(`API ${longIdentifier.slice(0, 71)}…`);
		expect(descriptionMatch?.[1]).toBe(
			"Normal prose description with several words that exceeds the card description budget so word-boundary clamping still avoids cutting a trailing word in half when enough text precedes the…",
		);
	});
});

describe("serveSiteOg handler guards", () => {
	const staticCards = indexRouteOg(createRouter({ routeTree }).routesByPath);

	function callSiteOg(urlPath: string, splat: string | undefined) {
		return serveSiteOg({
			request: new Request(`https://deltafold.localhost${urlPath}`),
			splat,
			staticCards,
			blogRoute: "/blog",
			resolveBlogPost: (slug) =>
				slug === "introducing-deltafold" ? blogPostOgCard(samplePost) : undefined,
		});
	}

	it("renders a valid 1200x630 WebP for an existing blog post", async () => {
		const card = blogPostOgCard(samplePost);
		expect(card.eyebrow).toEqual({
			primary: "November 28, 2026",
			secondary: "By YLfjuk",
		});

		const response = callSiteOg(
			"/og/blog/introducing-deltafold/image.webp",
			"blog/introducing-deltafold/image.webp",
		);
		await expectValidWebpResponse(response);
	});

	it.each([
		["missing blog post", "/og/blog/missing/image.webp", "blog/missing/image.webp"],
		["extra blog segment", "/og/blog/a/b/image.webp", "blog/a/b/image.webp"],
		["unknown static route", "/og/unknown/image.webp", "unknown/image.webp"],
		["literal param segment", "/og/blog/$slug/image.webp", "blog/$slug/image.webp"],
		["query string on static route", "/og/blog/image.webp?x=1", "blog/image.webp"],
		[
			"query string on blog post",
			"/og/blog/introducing-deltafold/image.webp?v=2",
			"blog/introducing-deltafold/image.webp",
		],
		["trailing slash on static route", "/og/blog/image.webp/", "blog/image.webp"],
		["trailing slash on home route", "/og/image.webp/", "image.webp"],
		["percent-encoded segment", "/og/%62log/image.webp", "blog/image.webp"],
		["percent-encoded slash", "/og/blog%2Fimage.webp", "blog/image.webp"],
	])("returns 404 without Cache-Control for %s", (_label, urlPath, splat) => {
		const response = callSiteOg(urlPath, splat);

		expect(response.status).toBe(404);
		expect(response.headers.get("Cache-Control")).toBeNull();
	});
});

describe("serveDocsOg handler and docs OG cards", () => {
	it.each(docsPages)(
		"renders a valid 1200x630 WebP with hierarchy badges for %s",
		async (_name, page, badges) => {
			const card = docsOgCard(page);
			const canonicalPath = getPageImageUrl(page).url;
			const splat = canonicalPath.replace(/^\/og\/docs\//, "");

			expect(card.badges).toEqual(badges);
			expect(card.footerPath).toBe(page.url);

			await expectValidWebpResponse(callDocsOg(canonicalPath, splat));
		},
	);

	it.each([
		["missing docs page", "/og/docs/missing/image.webp", "missing/image.webp"],
		[
			"non-canonical filename",
			"/og/docs/packages/deltafold/versions/0.2.2/other.webp",
			"packages/deltafold/versions/0.2.2/other.webp",
		],
		["query string", "/og/docs/image.webp?v=2", "image.webp"],
		["trailing slash", "/og/docs/image.webp/", "image.webp"],
		[
			"percent-encoded slash",
			"/og/docs/concepts%2Fhistory/image.webp",
			"concepts/history/image.webp",
		],
	])("returns 404 without Cache-Control for %s", (_label, urlPath, splat) => {
		const response = callDocsOg(urlPath, splat);

		expect(response.status).toBe(404);
		expect(response.headers.get("Cache-Control")).toBeNull();
	});
});
