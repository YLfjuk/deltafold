import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { blogPosts, blogRoute, renderRss } from "@/lib/blog";
import { absoluteUrl } from "@/lib/seo";

export const Route = createFileRoute("/blog/rss.xml")({
	server: {
		handlers: {
			GET: () =>
				new Response(
					renderRss({
						title: `${siteConfig.name} blog`,
						description: "Releases, design notes, and how deltafold works.",
						url: absoluteUrl(blogRoute),
						feedUrl: absoluteUrl(`${blogRoute}/rss.xml`),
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
