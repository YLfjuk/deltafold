import { createFileRoute } from "@tanstack/react-router";
import { generateOGImage } from "fumadocs-ui/og/takumi";

import { siteConfig } from "@/configs/site";
import { source } from "@/lib/docs";

export const Route = createFileRoute("/og/docs/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				// The last segment is the image file name.
				const slugs = (params._splat?.split("/") ?? [])
					.filter((slug) => slug.length > 0)
					.slice(0, -1);
				const page = source.getPage(slugs);
				if (!page) return new Response(undefined, { status: 404 });

				return generateOGImage({
					title: page.data.title,
					description: page.data.description,
					site: siteConfig.name,
					format: "webp",
				});
			},
		},
	},
});
