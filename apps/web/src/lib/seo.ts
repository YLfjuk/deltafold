import { envConfig } from "@/configs/env";
import { siteConfig } from "@/configs/site";

export type JsonLd = { readonly "@type": string } & Readonly<Record<string, unknown>>;

type Options = {
	title: string;
	description: string;
	/**
	 * Relative to the site root, like the other paths. Without it, no canonical link or
	 * `og:url`, as for the root defaults that pages override.
	 */
	path?: string;
	/** A 1200 × 630 WebP card, as the docs image route renders. */
	image?: { path: string; alt: string };
	markdownPath?: string;
	feed?: { title: string; path: string };
	jsonLd?: JsonLd;
	/** `article` for docs pages and posts. */
	type?: "website" | "article";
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
	} = options;
	const url = path === undefined ? undefined : absoluteUrl(path);

	return {
		meta: [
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
						{ property: "og:image:type", content: "image/webp" },
						{ property: "og:image:width", content: "1200" },
						{ property: "og:image:height", content: "630" },
						{ property: "og:image:alt", content: image.alt },
					]
				: []),
			// X reads the title, description, and image from the Open Graph tags.
			{ name: "twitter:card", content: image ? "summary_large_image" : "summary" },
		],
		links: [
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
						children: serializeJsonLd({ "@context": "https://schema.org", ...jsonLd }),
					},
				]
			: [],
	};
}

/** The document defaults for every page. Pages replace the title and tags. */
export function rootSeo(stylesheet: string) {
	const head = seo({ title: siteConfig.name, description: siteConfig.description });

	return {
		...head,
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			...head.meta,
		],
		links: [
			{ rel: "stylesheet", href: stylesheet },
			{ rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
			...head.links,
		],
	};
}

export function websiteJsonLd(): JsonLd {
	return {
		"@type": "WebSite",
		name: siteConfig.name,
		description: siteConfig.description,
		url: absoluteUrl("/"),
	};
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
