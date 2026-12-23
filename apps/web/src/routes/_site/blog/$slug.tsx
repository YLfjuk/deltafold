import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { blogClient } from "@/lib/blog";
import { ogImageUrl } from "@/lib/og";
import { blogPostingJsonLd, seo } from "@/lib/seo";
import { BlogPost, loadPost } from "@/pages/blog";
import { NotFound } from "@/pages/not-found";

export const Route = createFileRoute("/_site/blog/$slug")({
	loader: async ({ params }) => {
		const data = await loadPost({ data: params.slug });
		await blogClient.get(data.file)?.preload();
		return data;
	},
	head: ({ loaderData }) => {
		if (!loaderData) return {};

		const { post } = loaderData;
		const imagePath = ogImageUrl(post.url);

		return seo({
			title: `${post.title} | ${siteConfig.name}`,
			description: post.description,
			path: post.url,
			image: { path: imagePath, alt: post.title },
			type: "article",
			jsonLd: blogPostingJsonLd({
				title: post.title,
				description: post.description,
				path: post.url,
				image: imagePath,
				date: post.date,
				author: post.author,
			}),
		});
	},
	component: Page,
	// Renders inside the site layout, unlike the router's default.
	notFoundComponent: NotFound,
});

function Page() {
	const data = Route.useLoaderData();

	return <BlogPost {...data} />;
}
