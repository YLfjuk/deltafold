import { createFileRoute } from "@tanstack/react-router";

import { docsLlms, source } from "@/lib/docs";

export const Route = createFileRoute("/llms.mdx/docs/$")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const slugs = params._splat?.split("/").filter((slug) => slug.length > 0) ?? [];
				const page = source.getPage(slugs);

				if (!page) return new Response(undefined, { status: 404 });

				return new Response(await docsLlms.page(page), {
					headers: { "Content-Type": "text/markdown; charset=utf-8" },
				});
			},
		},
	},
});
