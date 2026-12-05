import { createFileRoute } from "@tanstack/react-router";
import { generateOGImage } from "fumadocs-ui/og/takumi";

import { siteConfig } from "@/configs/site";
import { getPageImageUrl, source } from "@/lib/docs";

export const Route = createFileRoute("/og/docs/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const segments = (params._splat?.split("/") ?? []).filter(
					(segment) => segment.length > 0,
				);
				const page = source.getPage(segments.slice(0, -1));

				// Only the canonical image path renders, so other file names cannot add renders.
				if (!page || getPageImageUrl(page).segments.at(-1) !== segments.at(-1)) {
					return new Response(undefined, { status: 404 });
				}

				const image = generateOGImage({
					title: page.data.title,
					description: page.data.description,
					site: siteConfig.name,
					format: "webp",
				});
				// Images change only with a deploy.
				image.headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
				return image;
			},
		},
	},
});
