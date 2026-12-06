import { createFileRoute } from "@tanstack/react-router";

import { blog } from "@/lib/blog";
import { ogNotFound, renderOgCard, resolveSiteOgCard } from "@/lib/og";

export const Route = createFileRoute("/og/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const card = resolveSiteOgCard(params._splat, (slug) => {
					const post = blog.getPage([slug]);

					if (!post) return undefined;

					return {
						slug: post.slugs.join("/"),
						title: post.data.title,
						description: post.data.description,
						date: post.data.date,
						author: post.data.author,
					};
				});

				return card === undefined ? ogNotFound() : renderOgCard(card);
			},
		},
	},
});
