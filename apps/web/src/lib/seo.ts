import type { ComponentProps } from "react";

import { envConfig } from "@/configs/env";
import { siteConfig } from "@/configs/site";
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH } from "@/lib/og";

type JsonLd = { readonly "@type": string } & Readonly<Record<string, unknown>>;

type Options = {
	title: string;
	description: string;
	/**
	 * Relative to the site root, like the other paths. Without it, no canonical link or
	 * `og:url`, as for the root defaults that pages override.
	 */
	path?: string;
	/** A 1200 × 630 WebP card rendered by the OG image routes. */
	image?: { path: string; alt: string };
	markdownPath?: string;
	feed?: { title: string; path: string };
	/** Several items share one `@graph`. */
	jsonLd?: JsonLd | ReadonlyArray<JsonLd>;
	/** `article` for docs pages and posts. */
	type?: "website" | "article";
	/** Placed before the generated tags, so `charSet` can come first. */
	meta?: ReadonlyArray<ComponentProps<"meta">>;
	links?: ReadonlyArray<ComponentProps<"link">>;
};

export function seo(options: Options) {
	const {
		title,
		description,
		path,
		image,
		markdownPath,
		feed,
		jsonLd,
		type = "website",
		meta = [],
		links = [],
	} = options;
	const url = path === undefined ? undefined : absoluteUrl(path);

	return {
		meta: [
			...meta,
			{ title },
			{ name: "description", content: description },
			{ property: "og:title", content: title },
			{ property: "og:description", content: description },
			{ property: "og:type", content: type },
			{ property: "og:site_name", content: siteConfig.name },
			...(url ? [{ property: "og:url", content: url }] : []),
			...(image
				? [
						{ property: "og:image", content: absoluteUrl(image.path) },
						{ property: "og:image:type", content: OG_IMAGE_CONTENT_TYPE },
						{ property: "og:image:width", content: String(OG_IMAGE_WIDTH) },
						{ property: "og:image:height", content: String(OG_IMAGE_HEIGHT) },
						{ property: "og:image:alt", content: image.alt },
					]
				: []),
			// X reads the title, description, and image from the Open Graph tags.
			{ name: "twitter:card", content: image ? "summary_large_image" : "summary" },
		],
		links: [
			...links,
			...(url ? [{ rel: "canonical", href: url }] : []),
			...(markdownPath
				? [{ rel: "alternate", type: "text/markdown", href: absoluteUrl(markdownPath) }]
				: []),
			...(feed
				? [
						{
							rel: "alternate",
							type: "application/rss+xml",
							title: feed.title,
							href: absoluteUrl(feed.path),
						},
					]
				: []),
		],
		scripts: jsonLd
			? [
					{
						type: "application/ld+json",
						children: serializeJsonLd(
							// `Array.isArray` leaves a readonly list in the other branch, so this checks for one item.
							"@type" in jsonLd
								? { "@context": "https://schema.org", ...jsonLd }
								: { "@context": "https://schema.org", "@graph": jsonLd },
						),
					},
				]
			: [],
	};
}

type WebsiteOptions = {
	image?: string;
};

export function websiteJsonLd(options: WebsiteOptions = {}): JsonLd {
	const { image } = options;

	return {
		"@type": "WebSite",
		name: siteConfig.name,
		description: siteConfig.description,
		url: absoluteUrl("/"),
		...(image ? { image: absoluteUrl(image) } : {}),
	};
}

type SoftwarePackage = {
	readonly name: string;
	readonly description: string;
	/** The package's folder under `packages/`. */
	readonly folder: string;
	/** Whether npm has a release of the package. */
	readonly published: boolean;
};

export function softwareApplicationJsonLd(packages: ReadonlyArray<SoftwarePackage>): JsonLd {
	return {
		"@type": "SoftwareApplication",
		name: siteConfig.name,
		description: siteConfig.description,
		url: absoluteUrl("/"),
		applicationCategory: "DeveloperApplication",
		operatingSystem: "Any",
		isAccessibleForFree: true,
		license: "https://opensource.org/license/mit",
		offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
		sameAs: [siteConfig.repositoryUrl, npmUrl(siteConfig.name)],
		hasPart: packages.map(({ name, description, folder, published }) => ({
			"@type": "SoftwareSourceCode",
			name,
			description,
			codeRepository: `${siteConfig.repositoryUrl}/tree/main/packages/${folder}`,
			programmingLanguage: "TypeScript",
			...(published ? { url: npmUrl(name) } : {}),
		})),
	};
}

function npmUrl(name: string): string {
	return `https://www.npmjs.com/package/${name}`;
}

type ArticleOptions = {
	title: string;
	description: string;
	path: string;
	image?: string;
};

export function techArticleJsonLd(options: ArticleOptions): JsonLd {
	const { title, description, path, image } = options;

	return {
		"@type": "TechArticle",
		headline: title,
		description,
		url: absoluteUrl(path),
		...(image ? { image: absoluteUrl(image) } : {}),
		isPartOf: { "@type": "WebSite", name: siteConfig.name, url: absoluteUrl("/") },
	};
}

type BlogPostingOptions = ArticleOptions & {
	/** An ISO 8601 date. */
	date: string;
	author: string;
};

export function blogPostingJsonLd(options: BlogPostingOptions): JsonLd {
	const { title, description, path, image, date, author } = options;

	return {
		"@type": "BlogPosting",
		headline: title,
		description,
		url: absoluteUrl(path),
		datePublished: date,
		author: { "@type": "Person", name: author },
		...(image ? { image: absoluteUrl(image) } : {}),
		publisher: { "@type": "Organization", name: siteConfig.name, url: absoluteUrl("/") },
	};
}

export function absoluteUrl(path: string): string {
	return new URL(path, envConfig.siteUrl).href;
}

/** Escapes `<` so a value such as `</script>` cannot close the script element. */
function serializeJsonLd(value: Readonly<Record<string, unknown>>): string {
	return JSON.stringify(value).replaceAll("<", "\\u003c");
}
