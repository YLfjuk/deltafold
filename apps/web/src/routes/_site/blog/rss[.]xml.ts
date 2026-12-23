import { createFileRoute } from "@tanstack/react-router";

import { blogConfig } from "@/configs/blog";
import { renderRss } from "@/core/rss";
import { blogRoute } from "@/lib/blog";
import { blogPosts } from "@/lib/blog/server";
import { absoluteUrl } from "@/lib/seo";

export const Route = createFileRoute("/_site/blog/rss.xml")({
	server: {
		handlers: {
			GET: (): Response =>
				new Response(
					renderRss({
						title: blogConfig.title,
						description: blogConfig.description,
						url: absoluteUrl(blogRoute),
						feedUrl: absoluteUrl(Route.to),
						items: blogPosts().map((post) => ({
							title: post.data.title,
							description: post.data.description,
							url: absoluteUrl(post.url),
							date: post.data.date,
							author: post.data.author,
						})),
					}),
					{ headers: { "Content-Type": "application/rss+xml; charset=utf-8" } },
				),
		},
	},
});

export { Route as BlogRssRoute };
