import { Context } from "effect";
import type { Effect, Option } from "effect";

export type DocsPage = {
	readonly url: string;
	readonly title: string;
	readonly description: string | undefined;
	readonly markdown: string;
};

export type DocsSearchResult = {
	readonly url: string;
	readonly type: "page" | "heading" | "text";
	readonly content: string;
};

export type DocsResource = {
	/** Relative to the site root. */
	readonly path: string;
	readonly name: string;
	readonly description: string;
	readonly text: Effect.Effect<string>;
};

/** The docs content that the search, page, and resource handlers read. */
export class DocsCatalog extends Context.Service<
	DocsCatalog,
	{
		readonly search: (query: string) => Effect.Effect<ReadonlyArray<DocsSearchResult>>;
		/** `path` is a docs page path such as `/docs/getting-started`. */
		readonly page: (path: string) => Effect.Effect<Option.Option<DocsPage>>;
		readonly resources: ReadonlyArray<DocsResource>;
	}
>()("@deltafold/web/DocsCatalog") {}
