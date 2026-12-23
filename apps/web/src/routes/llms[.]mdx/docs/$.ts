import { createFileRoute } from "@tanstack/react-router";

import { docsPageMarkdown } from "@/lib/docs/server";

export const Route = createFileRoute("/llms.mdx/docs/$")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const slugs = params._splat?.split("/").filter((slug) => slug.length > 0) ?? [];
				const markdown = await docsPageMarkdown(slugs);

				if (markdown === undefined) return new Response(undefined, { status: 404 });

				return new Response(markdown, {
					headers: { "Content-Type": "text/markdown; charset=utf-8" },
				});
			},
		},
	},
});
