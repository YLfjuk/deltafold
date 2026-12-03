import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Blog } from "@/pages/blog";
import { Route as BlogRssRoute } from "./rss[.]xml";

export const Route = createFileRoute("/_site/blog/")({
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Blog | ${siteConfig.name}`,
			description: "Releases, design notes, and how deltafold works.",
			path: Route.to,
			feed: { title: `${siteConfig.name} blog`, path: BlogRssRoute.to },
		}),
	component: Blog,
});
