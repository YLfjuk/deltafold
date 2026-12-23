import { createFileRoute } from "@tanstack/react-router";

import { docsOgCard } from "@/lib/docs";
import { source } from "@/lib/docs/server";
import { serveDocsOg } from "@/lib/og/server";

export const Route = createFileRoute("/og/docs/$")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				serveDocsOg({
					request,
					splat: params._splat,
					resolveDocsPage: (slugs) => {
						const page = source.getPage([...slugs]);

						if (page === undefined || page.slugs.join("/") !== slugs.join("/")) {
							return undefined;
						}

						return docsOgCard({
							slugs: page.slugs,
							url: page.url,
							title: page.data.title,
							description: page.data.description,
						});
					},
				}),
		},
	},
});
