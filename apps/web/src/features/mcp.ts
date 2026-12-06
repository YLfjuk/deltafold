import { Context, Effect, Layer, Option, Result, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";

import { siteConfig } from "@/configs/site";
import {
	findGuidePackage,
	guidePackages,
	routePolicies,
	upgradeGuide,
	versionsOf,
} from "@/features/upgrade-guide";
import type { RoutePath } from "@/lib/router";
import { absoluteUrl } from "@/lib/seo";
import manifest from "../../package.json" with { type: "json" };

export const mcpRoute = "/api/mcp" satisfies RoutePath;

type DocsPage = {
	readonly url: string;
	readonly title: string;
	readonly description: string | undefined;
	readonly markdown: string;
};

type DocsSearchResult = {
	readonly url: string;
	readonly type: "page" | "heading" | "text";
	readonly content: string;
};

type DocsResource = {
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

/** The most search results one call returns. */
const searchLimit = 10;

const GuideFailure = Schema.Struct({
	code: Schema.Literals(["unknown-package", "unresolvable"]),
	message: Schema.String,
});

const ListPackages = Tool.make("list_packages", {
	description:
		"List the packages whose upgrade guides get_migration_guide resolves, with their versions.",
	success: Schema.Struct({
		packages: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				name: Schema.String,
				example: Schema.Boolean,
				versions: Schema.Array(Schema.String),
			}),
		),
	}),
})
	.annotate(Tool.Title, "List packages")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

const GetMigrationGuide = Tool.make("get_migration_guide", {
	description:
		"Resolve the upgrade or downgrade plan between two versions of a package and return its guide as Markdown.",
	parameters: Schema.Struct({
		package: Schema.String.annotate({ description: "A package id from list_packages." }),
		from: Schema.String.annotate({ description: "The installed version." }),
		to: Schema.String.annotate({ description: "The target version." }),
		policy: Schema.optionalKey(
			Schema.Literals(routePolicies).annotate({
				description: "Picks one route when several connect the versions.",
			}),
		),
		route: Schema.optionalKey(
			Schema.String.annotate({
				description:
					"A route identifier from an unresolvable error that lists several routes. Selects that route.",
			}),
		),
	}),
	success: Schema.Struct({
		package: Schema.String,
		from: Schema.String,
		to: Schema.String,
		direction: Schema.String,
		route: Schema.String,
		actions: Schema.Array(Schema.String),
		markdown: Schema.String,
	}),
	failure: GuideFailure,
})
	.annotate(Tool.Title, "Get migration guide")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

const SearchDocs = Tool.make("search_docs", {
	description: `Search the ${siteConfig.name} docs. Returns up to ${searchLimit} matching pages, headings, and passages with their URLs.`,
	parameters: Schema.Struct({
		query: Schema.NonEmptyString.annotate({ description: "The words to search for." }),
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

const GetPage = Tool.make("get_page", {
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
	failure: Schema.Struct({ code: Schema.Literal("not-found"), message: Schema.String }),
})
	.annotate(Tool.Title, "Get docs page")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

const tools = Toolkit.make(ListPackages, GetMigrationGuide, SearchDocs, GetPage);

/**
 * The path of a docs page from a path or URL that may carry a heading, a `.md` suffix, or the
 * `/llms.mdx` prefix of a Markdown copy.
 */
function docsPagePath(input: string): string {
	const { pathname } = new URL(input, absoluteUrl("/"));

	return pathname
		.replace(/^\/llms\.mdx(?=\/)/, "")
		.replace(/\.md$/, "")
		.replace(/\/$/, "");
}

const handlers = tools.toLayer(
	Effect.gen(function* () {
		const catalog = yield* DocsCatalog;

		return tools.of({
			list_packages: () =>
				Effect.succeed({
					packages: guidePackages.map((entry) => ({
						id: entry.id,
						name: entry.package.name,
						example: entry.example,
						versions: versionsOf(entry),
					})),
				}),
			get_migration_guide: ({ package: id, ...request }) => {
				const entry = findGuidePackage(id);

				if (entry === undefined) {
					return Effect.fail({
						code: "unknown-package" as const,
						message: `Unknown package "${id}". Known packages: ${guidePackages.map((known) => known.id).join(", ")}.`,
					});
				}

				return Result.match(upgradeGuide(entry, request), {
					onFailure: (error) =>
						Effect.fail({ code: "unresolvable" as const, message: error.message }),
					onSuccess: ({ html: _html, ...guide }) => Effect.succeed(guide),
				});
			},
			search_docs: ({ query }) =>
				catalog
					.search(query)
					.pipe(Effect.map((results) => ({ results: results.slice(0, searchLimit) }))),
			get_page: ({ path }) =>
				catalog.page(docsPagePath(path)).pipe(
					Effect.flatMap(
						Option.match({
							onNone: () =>
								Effect.fail({
									code: "not-found" as const,
									message: `No docs page at "${path}". search_docs finds pages, and /llms.txt lists them all.`,
								}),
							onSome: ({ description, ...page }) =>
								Effect.succeed(
									description === undefined ? page : { ...page, description },
								),
						}),
					),
				),
		});
	}),
);

/** Each docs version's `llms.txt` and each package's changelog, read on request. */
const resources = Layer.unwrap(
	Effect.gen(function* () {
		const catalog = yield* DocsCatalog;

		return Layer.mergeAll(
			Layer.empty,
			...catalog.resources.map(({ path, name, description, text }) =>
				McpServer.resource({
					uri: absoluteUrl(path),
					name,
					description,
					mimeType: "text/markdown",
					content: text,
				}),
			),
		);
	}),
);

const server = Layer.mergeAll(McpServer.toolkit(tools), resources).pipe(
	Layer.provide(handlers),
	Layer.provide(
		// Each request runs its own server, so no state ties a client to one server instance.
		McpServer.layerHttpRequestScoped({
			name: siteConfig.name,
			version: manifest.version,
			description: siteConfig.description,
			websiteUrl: absoluteUrl("/"),
			path: mcpRoute,
			protocols: [McpProtocol.v2026_07_28],
		}),
	),
	Layer.provide(HttpServer.layerServices),
);

/**
 * The MCP endpoint over the given docs. Build it once per server instance, so every request
 * shares it.
 */
export function makeMcp(catalog: Layer.Layer<DocsCatalog>) {
	return HttpRouter.toWebHandler(server.pipe(Layer.provide(catalog)), { disableLogger: true });
}
