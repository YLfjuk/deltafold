import { createFileRoute } from "@tanstack/react-router";

import { source } from "@/lib/docs";
import { ogNotFound, renderOgCard, resolveDocsOgCard } from "@/lib/og";

export const Route = createFileRoute("/og/docs/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const card = resolveDocsOgCard(params._splat, (slugs) => {
					const page = source.getPage(slugs);

					if (!page) return undefined;

					return {
						slugs: page.slugs,
						url: page.url,
						title: page.data.title,
						description: page.data.description,
					};
				});

				return card === undefined ? ogNotFound() : renderOgCard(card);
			},
		},
	},
});
