import { createFileRoute, notFound } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { blog } from "@/lib/blog";
import { blogPostImageUrl } from "@/lib/og";
import { blogPostingJsonLd, seo } from "@/lib/seo";
import { BlogPost } from "@/pages/blog";
import { NotFound } from "@/pages/not-found";

export const Route = createFileRoute("/_site/blog/$slug")({
	loader: async ({ params }) => {
		const post = blog.getPage([params.slug]);

		if (!post) throw notFound();

		await post.data.preload();

		const { title, description, date, author } = post.data;
		return {
			slug: post.slugs.join("/"),
			url: post.url,
			title,
			description,
			date,
			author,
		};
	},
	head: ({ loaderData }) =>
		loaderData
			? seo({
					title: `${loaderData.title} | ${siteConfig.name}`,
					description: loaderData.description,
					path: loaderData.url,
					image: {
						path: blogPostImageUrl(loaderData.slug),
						alt: loaderData.title,
					},
					type: "article",
					jsonLd: blogPostingJsonLd({
						title: loaderData.title,
						description: loaderData.description,
						path: loaderData.url,
						image: blogPostImageUrl(loaderData.slug),
						date: loaderData.date,
						author: loaderData.author,
					}),
				})
			: {},
	component: Page,
	// Renders inside the site layout, unlike the router's default.
	notFoundComponent: NotFound,
});

function Page() {
	const { slug } = Route.useParams();

	return <BlogPost slug={slug} />;
}
