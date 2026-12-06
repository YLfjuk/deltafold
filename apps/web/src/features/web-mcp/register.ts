import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import { Tool } from "effect/ai";

import { DocsCatalog, handlers, tools } from "@/features/mcp";
import type { DocsSearchResult } from "@/features/mcp";

const SearchResults = Schema.Array(
	Schema.Struct({
		url: Schema.String,
		type: Schema.Literals(["page", "heading", "text"]),
		content: Schema.String,
	}),
);

/** A Markdown copy opens with `# <title> (<url>)`. */
const titleLine = /^# (?<title>.+) \(\/\S*\)$/m;

/**
 * The same docs the server reads, fetched from the site's search API and Markdown copies. Only
 * a 404 means a page is missing. Other failed requests reject the tool call, so the agent sees
 * an error it can retry.
 */
const catalog = Layer.succeed(DocsCatalog)({
	search: (query) =>
		Effect.promise(async (signal) => {
			const response = await fetch(`/api/search?query=${encodeURIComponent(query)}`, {
				signal,
			});

			if (!response.ok) throw new Error(`Docs search failed with status ${response.status}.`);

			return response.json();
		}).pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(SearchResults)),
			Effect.map((results): ReadonlyArray<DocsSearchResult> =>
				results.map(({ url, type, content }) => ({ url, type, content })),
			),
			Effect.orDie,
		),
	page: (path) =>
		Effect.promise(async (signal) => {
			const response = await fetch(`/llms.mdx${path}`, { signal });

			if (response.status === 404) return undefined;

			if (!response.ok)
				throw new Error(`Reading ${path} failed with status ${response.status}.`);

			return response.text();
		}).pipe(
			Effect.map((markdown) => {
				const title = markdown?.match(titleLine)?.groups?.title;

				return markdown === undefined || title === undefined
					? Option.none()
					: Option.some({ url: path, title, description: undefined, markdown });
			}),
		),
	resources: [],
});

/** The part of `document.modelContext` that registration uses. */
export type ToolRegistry = {
	registerTool(
		tool: WebMCP.ModelContextTool,
		options: WebMCP.ModelContextRegisterToolOptions,
	): Promise<void>;
};

/** Registers each tool with the browser until `signal` aborts. */
export async function registerTools(modelContext: ToolRegistry, signal: AbortSignal) {
	const toolkit = await Effect.runPromise(
		tools.pipe(Effect.provide(handlers.pipe(Layer.provide(catalog)))),
	);

	for (const tool of Object.values(toolkit.tools)) {
		const run = (input: unknown, options: { readonly signal: AbortSignal }) =>
			Effect.runPromise(
				Schema.decodeUnknownEffect(Schema.Json)(input).pipe(
					Effect.flatMap((params) => toolkit.handle(tool.name, params)),
					Effect.flatMap(Stream.runLast),
					Effect.map(
						Option.match({
							onNone: () => null,
							onSome: (result) => result.encodedResult,
						}),
					),
					// Tool failures are plain `{ code, message }` objects. Other errors carry a message.
					Effect.catch((error) =>
						Effect.succeed({
							error:
								"code" in error
									? error
									: { code: "invalid-input", message: error.message },
						}),
					),
				),
				{ signal: options.signal },
			);

		// A browser may refuse tools, for example when the user turned them off.
		await modelContext
			.registerTool(
				{
					name: tool.name,
					title: Context.getOrUndefined(tool.annotations, Tool.Title),
					description: Tool.getDescription(tool) ?? tool.name,
					inputSchema: Tool.getJsonSchema(tool),
					annotations: { readOnlyHint: Context.get(tool.annotations, Tool.Readonly) },
					execute: (input, options) => run(input, options),
				},
				{ signal },
			)
			.catch(() => {});
	}
}
