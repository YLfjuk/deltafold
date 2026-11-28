import { envConfig } from "@/configs/env";
import { siteConfig } from "@/configs/site";

type Options = {
	title: string;
	description: string;
	/** Relative to the site root, like the other paths. */
	path: string;
	/** A 1200 × 630 WebP card, as the docs image route renders. */
	image?: { path: string; alt: string };
	markdownPath?: string;
};

export function seo(options: Options) {
	const { title, description, path, image, markdownPath } = options;
	const url = absoluteUrl(path);

	return {
		meta: [
			{ title },
			{ name: "description", content: description },
			{ property: "og:title", content: title },
			{ property: "og:description", content: description },
			{ property: "og:type", content: "website" },
			{ property: "og:site_name", content: siteConfig.name },
			{ property: "og:url", content: url },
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
			{ rel: "canonical", href: url },
			...(markdownPath
				? [{ rel: "alternate", type: "text/markdown", href: absoluteUrl(markdownPath) }]
				: []),
		],
	};
}

function absoluteUrl(path: string): string {
	return new URL(path, envConfig.siteUrl).href;
}
