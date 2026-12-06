import { Effect, Option, Schema } from "effect";
import type { Context } from "effect";
import { Tool } from "effect/ai";

import { siteConfig } from "@/configs/site";
import { absoluteUrl } from "@/lib/seo";
import type { DocsCatalog } from "../catalog";

export const GetPage = Tool.make("get_page", {
	description: `Return a ${siteConfig.name} docs page as Markdown.`,
	parameters: Schema.Struct({
		path: Schema.String.annotate({
			description:
				"The page's path, such as /docs/getting-started, or its URL. A search_docs result URL works.",
		}),
	}),
	success: Schema.Struct({
		url: Schema.String,
		title: Schema.String,
		description: Schema.optionalKey(Schema.String),
		markdown: Schema.String,
	}),
	failure: Schema.Struct({
		code: Schema.Literals(["invalid-path", "not-found"]),
		message: Schema.String,
	}),
})
	.annotate(Tool.Title, "Get docs page")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

/**
 * The path of a docs page from a path or URL that may carry a heading, a `.md` suffix, or the
 * `/llms.mdx` prefix of a Markdown copy.
 */
function docsPagePath(input: string): string | undefined {
	return URL.parse(input, absoluteUrl("/"))
		?.pathname.replace(/^\/llms\.mdx(?=\/)/, "")
		.replace(/\.md$/, "")
		.replace(/\/$/, "");
}

export function getPage(catalog: Context.Service.Shape<typeof DocsCatalog>) {
	return ({ path }: Tool.Parameters<typeof GetPage>) => {
		const pagePath = docsPagePath(path);

		if (pagePath === undefined) {
			return Effect.fail({
				code: "invalid-path" as const,
				message: `"${path}" is not a path or URL. Pass a path such as /docs/getting-started.`,
			});
		}

		return catalog.page(pagePath).pipe(
			Effect.flatMap(
				Option.match({
					onNone: () =>
						Effect.fail({
							code: "not-found" as const,
							message: `No docs page at "${path}". search_docs finds pages, and /llms.txt lists them all.`,
						}),
					onSome: ({ description, ...page }) =>
						Effect.succeed(description === undefined ? page : { ...page, description }),
				}),
			),
		);
	};
}
