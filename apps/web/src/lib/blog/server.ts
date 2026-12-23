import "@tanstack/react-start/server-only";

import { loader } from "fumadocs-core/source";

import { blogRoute, posts } from "./source";

export const blog = loader({
	source: posts.toFumadocsSource(),
	baseUrl: blogRoute,
});

export type BlogPost = ReturnType<typeof blog.getPages>[number];

/** Every post, newest first. */
export function blogPosts(): BlogPost[] {
	return blog.getPages().toSorted((a, b) => b.data.date.localeCompare(a.data.date));
}
