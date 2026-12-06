import { Effect, Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";

import { siteConfig } from "@/configs/site";
import type { RoutePath } from "@/lib/router";
import { absoluteUrl } from "@/lib/seo";
import manifest from "../../../package.json" with { type: "json" };
import { DocsCatalog } from "./catalog";
import { handlers, tools } from "./toolkit";

export const mcpRoute = "/api/mcp" satisfies RoutePath;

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
