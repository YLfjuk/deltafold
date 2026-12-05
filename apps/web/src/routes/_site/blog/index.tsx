import { createFileRoute } from "@tanstack/react-router";

import { blogConfig } from "@/configs/blog";
import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Blog } from "@/pages/blog";
import { BlogRssRoute } from "./rss[.]xml";

export const Route = createFileRoute("/_site/blog/")({
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Blog | ${siteConfig.name}`,
			description: blogConfig.description,
			path: Route.to,
			feed: { title: blogConfig.title, path: BlogRssRoute.to },
		}),
	component: Blog,
});
