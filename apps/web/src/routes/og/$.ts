import { createFileRoute, createRouter } from "@tanstack/react-router";

import { blogPostOgCard, blogRoute } from "@/lib/blog";
import { blog } from "@/lib/blog/server";
import type { OgCardData } from "@/lib/og";
import { indexRouteOg, serveSiteOg } from "@/lib/og/server";
import { routeTree } from "@/routeTree.gen";

let staticCardsByPath: ReadonlyMap<string, OgCardData> | undefined;

function getStaticCards(): ReadonlyMap<string, OgCardData> {
	staticCardsByPath ??= indexRouteOg(createRouter({ routeTree }).routesByPath);
	return staticCardsByPath;
}

export const Route = createFileRoute("/og/$")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				serveSiteOg({
					request,
					splat: params._splat,
					staticCards: getStaticCards(),
					blogRoute,
					resolveBlogPost: (slug) => {
						const post = blog.getPage([slug]);

						if (post === undefined || post.slugs.join("/") !== slug) return undefined;

						return blogPostOgCard({
							url: post.url,
							title: post.data.title,
							description: post.data.description,
							date: post.data.date,
							author: post.data.author,
						});
					},
				}),
		},
	},
});
