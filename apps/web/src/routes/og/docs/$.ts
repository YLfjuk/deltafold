import { createFileRoute } from "@tanstack/react-router";

import { docsOgCard, source } from "@/lib/docs";
import { ogNotFound, parseOgImageSplat, renderOgCard } from "@/lib/og";

export const Route = createFileRoute("/og/docs/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const slugs = parseOgImageSplat(params._splat);

				if (slugs === undefined) return ogNotFound();

				const page = source.getPage([...slugs]);

				if (page === undefined || page.slugs.join("/") !== slugs.join("/")) {
					return ogNotFound();
				}

				return renderOgCard(
					docsOgCard({
						slugs: page.slugs,
						url: page.url,
						title: page.data.title,
						description: page.data.description,
					}),
				);
			},
		},
	},
});
