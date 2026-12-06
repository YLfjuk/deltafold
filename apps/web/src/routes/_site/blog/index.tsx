import { createFileRoute } from "@tanstack/react-router";

import { blogConfig } from "@/configs/blog";
import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Blog } from "@/pages/blog";
import { BlogRssRoute } from "./rss[.]xml";

export const Route = createFileRoute("/_site/blog/")({
	staticData: {
		og: {
			title: "Blog",
			description: blogConfig.description,
			badges: [{ label: "Editorial", tone: "orange" }],
			eyebrow: { primary: "Journal", secondary: "Releases & design notes" },
			footerLabel: blogConfig.title,
			footerTone: "upper",
		},
	},
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Blog | ${siteConfig.name}`,
			description: blogConfig.description,
			path: Route.to,
			image: { path: ogImageUrl(Route.to), alt: blogConfig.title },
			feed: { title: blogConfig.title, path: BlogRssRoute.to },
		}),
	component: Blog,
});
