import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { absoluteUrl, seo } from "@/lib/seo";
import { Blog } from "@/pages/blog";

export const Route = createFileRoute("/blog/")({
	head: () => {
		const head = seo({
			title: `Blog | ${siteConfig.name}`,
			description: "Releases, design notes, and how deltafold works.",
			path: "/blog",
		});
		return {
			...head,
			links: [
				...head.links,
				{
					rel: "alternate",
					type: "application/rss+xml",
					title: `${siteConfig.name} blog`,
					href: absoluteUrl("/blog/rss.xml"),
				},
			],
		};
	},
	component: Blog,
});
