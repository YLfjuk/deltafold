import { createFileRoute, createRouter } from "@tanstack/react-router";

import { blog, blogPostOgCard, blogRoute } from "@/lib/blog";
import type { OgCardData } from "@/lib/og";
import {
	indexRouteOg,
	ogNotFound,
	parseOgImageSplat,
	renderOgCard,
	resolveRouteOg,
} from "@/lib/og";
import { routeTree } from "@/routeTree.gen";

let staticCardsByPath: ReadonlyMap<string, OgCardData> | undefined;

function getStaticCards(): ReadonlyMap<string, OgCardData> {
	staticCardsByPath ??= indexRouteOg(createRouter({ routeTree }).routesByPath);
	return staticCardsByPath;
}

export const Route = createFileRoute("/og/$")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const segments = parseOgImageSplat(params._splat);

				if (segments === undefined) return ogNotFound();

				const staticCard = resolveRouteOg(getStaticCards(), segments);

				if (staticCard !== undefined) return renderOgCard(staticCard);

				const [prefix, slug] = segments;

				if (segments.length === 2 && `/${prefix}` === blogRoute && slug !== undefined) {
					const post = blog.getPage([slug]);

					if (post !== undefined && post.slugs.join("/") === slug) {
						return renderOgCard(
							blogPostOgCard({
								url: post.url,
								title: post.data.title,
								description: post.data.description,
								date: post.data.date,
								author: post.data.author,
							}),
						);
					}
				}

				return ogNotFound();
			},
		},
	},
});
