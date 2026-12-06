import { blogConfig } from "@/configs/blog";
import { pageMeta, siteConfig } from "@/configs/site";
import { formatDate } from "@/core/date";
import { docsPackages } from "@/lib/docs/packages";
import type { SplatRouteBase } from "@/lib/router";
import type { OgBadge, OgCardData } from "./card";

const ogRoute = "/og" satisfies SplatRouteBase;
const OG_IMAGE_FILENAME = "image.webp";
export const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

export const siteOgImage = {
	home: `${ogRoute}/${OG_IMAGE_FILENAME}`,
	blog: `${ogRoute}/blog/${OG_IMAGE_FILENAME}`,
	changelog: `${ogRoute}/changelog/${OG_IMAGE_FILENAME}`,
	upgrade: `${ogRoute}/upgrade/${OG_IMAGE_FILENAME}`,
	playground: `${ogRoute}/playground/${OG_IMAGE_FILENAME}`,
} as const;

export function blogPostImageUrl(slug: string): string {
	return `${ogRoute}/blog/${slug}/${OG_IMAGE_FILENAME}`;
}

export type OgBlogPost = {
	readonly slug: string;
	readonly title: string;
	readonly description: string;
	readonly date: string;
	readonly author: string;
};

export type OgDocsPage = {
	readonly slugs: ReadonlyArray<string>;
	readonly url: string;
	readonly title: string;
	readonly description?: string;
};

const defaultPackageNames: Readonly<Record<string, string>> = Object.fromEntries(
	docsPackages.map((pkg) => [pkg.folder, pkg.name]),
);

/**
 * Splits a route splat strictly so empty segments (`//` or leading/trailing `/`) fail
 * canonical matching instead of silently aliasing extra URLs to the same render.
 */
function strictSegments(splat: string | undefined): ReadonlyArray<string> | undefined {
	if (splat === undefined || splat.length === 0) return undefined;

	const segments = splat.split("/");

	if (segments.some((segment) => segment.length === 0)) return undefined;

	return segments;
}

export function resolveSiteOgCard(
	splat: string | undefined,
	getBlogPost: (slug: string) => OgBlogPost | undefined,
): OgCardData | undefined {
	const segments = strictSegments(splat);

	if (segments === undefined || segments.at(-1) !== OG_IMAGE_FILENAME) return undefined;

	if (segments.length === 1) {
		return {
			title: "Version history",
			titleAccent: "you can run.",
			description: siteConfig.description,
			badges: [{ label: "Overview", tone: "amber" }],
			footerPath: "/",
			footerLabel: siteConfig.name,
			footerTone: "output",
			visual: "home",
		};
	}

	if (segments.length === 2) {
		const [section] = segments;

		if (section === "blog") {
			return {
				title: "Blog",
				description: blogConfig.description,
				badges: [{ label: "Editorial", tone: "orange" }],
				eyebrow: { primary: "Journal", secondary: "Releases & design notes" },
				footerPath: "/blog",
				footerLabel: blogConfig.title,
				footerTone: "upper",
			};
		}

		if (section === "changelog") {
			return {
				title: pageMeta.changelog.title,
				description: pageMeta.changelog.description,
				badges: [
					{ label: "Changelog", tone: "amber" },
					{ label: "All packages", tone: "indigo" },
				],
				footerPath: "/changelog",
				footerLabel: "Release timeline",
				footerTone: "output",
				visual: "changelog",
			};
		}

		if (section === "upgrade") {
			return {
				title: pageMeta.upgrade.title,
				description: pageMeta.upgrade.description,
				badges: [{ label: "Upgrade guide", tone: "indigo" }],
				footerPath: "/upgrade",
				footerLabel: "Version planner",
				footerTone: "lower",
				visual: "upgrade",
			};
		}

		if (section === "playground") {
			return {
				title: pageMeta.playground.title,
				description: pageMeta.playground.description,
				badges: [{ label: "Playground", tone: "orange" }],
				footerPath: "/playground",
				footerLabel: "Browser workbench",
				footerTone: "upper",
				visual: "playground",
			};
		}

		return undefined;
	}

	if (segments.length === 3 && segments[0] === "blog") {
		const slug = segments[1];

		if (slug === undefined) return undefined;

		const post = getBlogPost(slug);

		if (post === undefined || post.slug !== slug) return undefined;

		return {
			title: post.title,
			description: post.description,
			badges: [{ label: "Blog", tone: "orange" }],
			eyebrow: { primary: formatDate(post.date), secondary: `By ${post.author}` },
			footerPath: `/blog/${post.slug}`,
			footerLabel: blogConfig.title,
			footerTone: "upper",
		};
	}

	return undefined;
}

export function resolveDocsOgCard(
	splat: string | undefined,
	getDocsPage: (slugs: string[]) => OgDocsPage | undefined,
	packageNameByFolder: Readonly<Record<string, string>> = defaultPackageNames,
): OgCardData | undefined {
	const segments = strictSegments(splat);

	if (segments === undefined || segments.at(-1) !== OG_IMAGE_FILENAME) return undefined;

	const slugs = segments.slice(0, -1);
	const page = getDocsPage(slugs);

	if (page === undefined || page.slugs.join("/") !== slugs.join("/")) return undefined;

	const description = page.description ?? siteConfig.description;
	const [first, folder, third, version, fifth] = page.slugs;

	if (first === "packages" && folder !== undefined) {
		const packageName = packageNameByFolder[folder] ?? folder;

		if (third === "changelog" && page.slugs.length === 3) {
			return {
				title: `${packageName} changelog`,
				description,
				badges: [
					{ label: packageName, tone: "package" },
					{ label: "Changelog", tone: "amber" },
				],
				footerPath: page.url,
				footerLabel: "Package releases",
				footerTone: "output",
				visual: "changelog",
			};
		}

		if (third === "versions" && version !== undefined) {
			const isApi = fifth === "api";
			const isNext = version === "next";
			const badges: OgBadge[] = [
				{ label: packageName, tone: "package" },
				{ label: isNext ? "next" : version, tone: isNext ? "next" : "released" },
				...(isApi ? [{ label: "API Reference", tone: "api" as const }] : []),
			];

			return {
				title: page.title,
				description,
				badges,
				eyebrow: isApi
					? { primary: "API Reference", secondary: `${packageName} · ${version}` }
					: {
							primary: packageName,
							secondary: isNext ? "Unreleased docs" : `v${version}`,
						},
				footerPath: page.url,
				footerLabel: isApi ? "API Reference" : "Package docs",
				footerTone: isApi ? "lower" : isNext ? "upper" : "output",
			};
		}
	}

	const section = first === "concepts" ? "Concepts" : "Documentation";
	const badges: OgBadge[] =
		first === "concepts"
			? [
					{ label: "Docs", tone: "indigo" },
					{ label: "Concepts", tone: "amber" },
				]
			: [{ label: "Docs", tone: "indigo" }];

	return {
		title: page.title,
		description,
		badges,
		eyebrow: { primary: section, secondary: siteConfig.name },
		footerPath: page.url,
		footerLabel: "Documentation",
		footerTone: "lower",
	};
}
