import { Schema } from "effect";
import { loader } from "fumadocs-core/source";
import { defineCollections } from "fumadocs-mdx/macro";

import type { RoutePath } from "@/lib/router";

export const blogRoute = "/blog" satisfies RoutePath;

const Frontmatter = Schema.Struct({
	title: Schema.NonEmptyString,
	description: Schema.NonEmptyString,
	author: Schema.NonEmptyString,
	/** Quote it in the frontmatter, so YAML keeps it a string. */
	date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
});

const posts = defineCollections({
	type: "doc",
	dir: "content/blog",
	postprocess: { includeProcessedMarkdown: false },
	schema: Schema.toStandardSchemaV1(Frontmatter),
});

export const blog = loader({
	source: posts.toFumadocsSource(),
	baseUrl: blogRoute,
});

export type BlogPost = ReturnType<typeof blog.getPages>[number];

export function blogPosts(): BlogPost[] {
	return blog.getPages().toSorted((a, b) => b.data.date.localeCompare(a.data.date));
}
