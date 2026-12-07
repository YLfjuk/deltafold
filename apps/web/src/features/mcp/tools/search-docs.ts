import { Effect, Schema } from "effect";
import type { Context } from "effect";
import { Tool } from "effect/ai";

import { siteConfig } from "@/configs/site";
import type { DocsCatalog } from "../catalog";

/** The most search results one call returns. */
const searchLimit = 10;

/** The longest query the tool accepts, so oversized input fails before it reaches the index. */
const queryMaxLength = 200;

export const SearchDocs = Tool.make("search_docs", {
	description: `Search the ${siteConfig.name} docs. Returns up to ${searchLimit} matching pages, headings, and passages with their URLs.`,
	parameters: Schema.Struct({
		query: Schema.NonEmptyString.check(Schema.isMaxLength(queryMaxLength)).annotate({
			description: "The words to search for.",
		}),
	}),
	success: Schema.Struct({
		results: Schema.Array(
			Schema.Struct({
				url: Schema.String,
				type: Schema.Literals(["page", "heading", "text"]),
				content: Schema.String,
			}),
		),
	}),
})
	.annotate(Tool.Title, "Search docs")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

export function searchDocs(catalog: Context.Service.Shape<typeof DocsCatalog>) {
	return ({ query }: Tool.Parameters<typeof SearchDocs>) =>
		catalog
			.search(query)
			.pipe(Effect.map((results) => ({ results: results.slice(0, searchLimit) })));
}
