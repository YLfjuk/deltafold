import { createFileRoute } from "@tanstack/react-router";

import { blogConfig } from "@/configs/blog";
import { siteConfig } from "@/configs/site";
import { blogRoute } from "@/lib/blog";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Blog } from "@/pages/blog";
import { BlogRssRoute } from "./rss[.]xml";

const title = "Blog";

export const Route = createFileRoute("/_site/blog/")({
	staticData: {
		og: {
			title,
			description: blogConfig.description,
			badges: [{ label: "Editorial", tone: "orange" }],
			eyebrow: { primary: "Journal", secondary: "Releases & design notes" },
			footerLabel: blogConfig.title,
			footerTone: "upper",
		},
	},
	head: () =>
		seo({
			title: `${title} | ${siteConfig.name}`,
			description: blogConfig.description,
			path: blogRoute,
			image: { path: ogImageUrl(blogRoute), alt: blogConfig.title },
			feed: { title: blogConfig.title, path: BlogRssRoute.to },
		}),
	component: Blog,
});
