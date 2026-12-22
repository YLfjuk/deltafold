import { createFileRoute } from "@tanstack/react-router";
import { Effect, Layer, Option } from "effect";

import { DocsCatalog, makeMcp } from "@/features/mcp";
import { changelogPages, docsLlms, docsSearch, source, versionIndexes } from "@/lib/docs/server";

const catalog = Layer.succeed(DocsCatalog)({
	search: (query) =>
		Effect.promise(() => docsSearch.search(query)).pipe(
			Effect.map((results) =>
				results.map(({ url, type, content }) => ({ url, type, content })),
			),
		),
	page: (path) => {
		const [root, ...slugs] = path.split("/").filter((segment) => segment.length > 0);
		const page = root === "docs" ? source.getPage(slugs) : undefined;

		if (page === undefined) return Effect.succeedNone;

		return Effect.promise(() => docsLlms.page(page)).pipe(
			Effect.map((markdown) =>
				Option.some({
					url: page.url,
					title: page.data.title,
					description: page.data.description,
					markdown,
				}),
			),
		);
	},
	resources: [
		...versionIndexes().map(({ path, title, text }) => ({
			path,
			name: `${title} docs index`,
			description: `The pages of the ${title} docs, as an llms.txt index.`,
			text: Effect.succeed(text),
		})),
		...changelogPages().map(({ name, page }) => ({
			path: `${page.url}.md`,
			name: `${name} changelog`,
			description: `Changes in each published version of ${name}.`,
			text: Effect.promise(() => docsLlms.page(page)),
		})),
	],
});

const mcp = makeMcp(catalog);

export const Route = createFileRoute("/api/mcp")({
	server: {
		handlers: {
			ANY: ({ request }) => mcp.handler(request),
		},
	},
});
