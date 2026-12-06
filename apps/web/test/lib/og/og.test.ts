import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import type { BlogPostOgSummary } from "@/lib/blog/og";
import { blogPostOgCard } from "@/lib/blog/og";
import type { DocsOgPage } from "@/lib/docs/og";
import { docsOgCard } from "@/lib/docs/og";
import type { OgRouteCard } from "@/lib/og";
import {
	indexRouteOg,
	OG_CACHE_CONTROL,
	ogImageUrl,
	ogNotFound,
	parseOgImageSplat,
	renderOgCard,
	resolveRouteOg,
} from "@/lib/og";

const staticCardFixtures = {
	home: {
		title: "Version history",
		titleAccent: "you can run.",
		description: "Plan migrations along the upgrade paths your package history declares.",
		badges: [{ label: "Overview", tone: "amber" }],
		footerLabel: "deltafold",
		footerTone: "output",
		visual: "home",
	},
	blog: {
		title: "Blog",
		description: "Releases, design notes, and how deltafold works.",
		badges: [{ label: "Editorial", tone: "orange" }],
		eyebrow: { primary: "Journal", secondary: "Releases & design notes" },
		footerLabel: "deltafold blog",
		footerTone: "upper",
	},
	changelog: {
		title: "Changelog",
		description: "Every release of every deltafold package, newest first.",
		badges: [
			{ label: "Changelog", tone: "amber" },
			{ label: "All packages", tone: "indigo" },
		],
		footerLabel: "Release timeline",
		footerTone: "output",
		visual: "changelog",
	},
	upgrade: {
		title: "Upgrade calculator",
		description:
			"Pick two versions of a package and read the upgrade guide its history resolves.",
		badges: [{ label: "Upgrade guide", tone: "indigo" }],
		footerLabel: "Version planner",
		footerTone: "lower",
		visual: "upgrade",
	},
	playground: {
		title: "Playground",
		description:
			"Run a scripted upgrade in a browser terminal and review the changes it makes.",
		badges: [{ label: "Playground", tone: "orange" }],
		footerLabel: "Browser workbench",
		footerTone: "upper",
		visual: "playground",
	},
} as const satisfies Record<string, OgRouteCard>;

function buildTestRoutesByPath() {
	const root = createRootRoute({});
	const site = createRoute({ getParentRoute: () => root, id: "/_site" });
	const tree = root.addChildren([
		site.addChildren([
			createRoute({
				getParentRoute: () => site,
				path: "/",
				staticData: { og: staticCardFixtures.home },
			}),
			createRoute({
				getParentRoute: () => site,
				path: "/blog/",
				staticData: { og: staticCardFixtures.blog },
			}),
			createRoute({
				getParentRoute: () => site,
				path: "/blog/$slug",
			}),
			createRoute({
				getParentRoute: () => site,
				path: "/changelog",
				staticData: { og: staticCardFixtures.changelog },
			}),
			createRoute({
				getParentRoute: () => site,
				path: "/upgrade",
				staticData: { og: staticCardFixtures.upgrade },
			}),
		]),
		createRoute({
			getParentRoute: () => root,
			path: "/playground",
			staticData: { og: staticCardFixtures.playground },
		}),
	]);

	return indexRouteOg(createRouter({ routeTree: tree }).routesByPath);
}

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

describe("OG URL and splat helpers", () => {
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
	])("rejects non-canonical splat %s with 404", (splat) => {
		const segments = parseOgImageSplat(splat);
		const response = segments === undefined ? ogNotFound() : new Response(undefined);

		expect(segments).toBeUndefined();
		expect(response.status).toBe(404);
	});
});

describe("static route OG resolution", () => {
	const routesByPath = buildTestRoutesByPath();

	it.each([
		["home", "/"],
		["blog index", "/blog"],
		["changelog", "/changelog"],
		["upgrade", "/upgrade"],
		["playground", "/playground"],
	])("resolves staticData.og and renders WebP for %s", async (_name, path) => {
		const splat = ogImageUrl(path).replace(/^\/og\//, "");
		const segments = parseOgImageSplat(splat);

		expect(segments).toBeDefined();

		if (segments === undefined) return;

		const card = resolveRouteOg(routesByPath, segments);

		expect(card).toBeDefined();
		expect(card?.footerPath).toBe(path);

		if (card === undefined) return;

		await expectValidWebpResponse(renderOgCard(card));
	});

	it.each([["unknown"], ["changelog", "extra"], ["blog", "$slug"], ["blog", "missing"]])(
		"returns undefined for unmatched route segments %j",
		(...segments) => {
			expect(resolveRouteOg(routesByPath, segments)).toBeUndefined();
		},
	);
});

describe("blog post OG cards", () => {
	it("includes formatted date and author context and renders valid WebP", async () => {
		const card = blogPostOgCard(samplePost);

		expect(card.eyebrow).toEqual({
			primary: "November 28, 2026",
			secondary: "By YLfjuk",
		});
		expect(card.footerPath).toBe(samplePost.url);
		expect(card.title).toBe(samplePost.title);

		await expectValidWebpResponse(renderOgCard(card));
	});
});

describe("docs OG cards", () => {
	it.each(docsPages)(
		"renders a valid WebP card with hierarchy badges for %s",
		async (_name, page, badges) => {
			const card = docsOgCard(page);

			expect(card.badges).toEqual(badges);
			expect(card.footerPath).toBe(page.url);

			await expectValidWebpResponse(renderOgCard(card));
		},
	);
});
