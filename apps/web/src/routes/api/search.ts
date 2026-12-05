import { createFileRoute } from "@tanstack/react-router";
import { createFromSource } from "fumadocs-core/search/server";

import { source } from "@/lib/docs";

const server = createFromSource(source, { language: "english" });

/** The search options the docs search sends. Others, such as `mode`, never reach the index. */
const supportedParams = ["query", "tag"];

export const Route = createFileRoute("/api/search")({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const url = new URL(request.url);
				const supported = new URL(url.pathname, url.origin);

				for (const name of supportedParams) {
					const value = url.searchParams.get(name);

					if (value !== null) supported.searchParams.set(name, value);
				}

				return server.GET(new Request(supported, request));
			},
		},
	},
});
