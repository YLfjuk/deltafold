import { createFileRoute } from "@tanstack/react-router";

import { docsSearch } from "@/lib/docs/server";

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

				return docsSearch.GET(new Request(supported, request));
			},
		},
	},
});
