import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Schema } from "effect";

import { blog, blogPosts } from "@/lib/blog/server";
import type { BlogPost } from "@/lib/blog/server";

export type PostSummary = {
	readonly slug: string;
	readonly url: string;
	readonly title: string;
	readonly description: string;
	readonly date: string;
	readonly author: string;
};

export const loadPosts = createServerFn({ method: "GET" }).handler(() => blogPosts().map(summary));

/** A post, the file its content is in, and the posts published before and after it. */
export const loadPost = createServerFn({ method: "GET" })
	.validator(Schema.toStandardSchemaV1(Schema.String))
	.handler(({ data: slug }) => {
		const page = blog.getPage([slug]);

		if (!page) throw notFound();

		const posts = blogPosts();
		const index = posts.findIndex((entry) => entry.url === page.url);
		const newer = index > 0 ? posts[index - 1] : undefined;
		const older = index >= 0 ? posts[index + 1] : undefined;

		return {
			post: summary(page),
			file: page.data.info.path,
			newerPost: newer && summary(newer),
			olderPost: older && summary(older),
		};
	});

function summary(post: BlogPost): PostSummary {
	const { title, description, date, author } = post.data;
	return { slug: post.slugs.join("/"), url: post.url, title, description, date, author };
}
