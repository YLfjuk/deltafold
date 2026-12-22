import { Schema } from "effect";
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

export const posts = defineCollections({
	type: "doc",
	dir: "content/blog",
	postprocess: { includeProcessedMarkdown: false },
	schema: Schema.toStandardSchemaV1(Frontmatter),
});

/** The compiled content of posts. Works in the browser, unlike `blog`. */
export const blogClient = posts.client();
