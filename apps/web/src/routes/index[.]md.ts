import { createFileRoute } from "@tanstack/react-router";

import { homeMarkdown } from "@/features/agent-files";

export const Route = createFileRoute("/index.md")({
	server: {
		handlers: {
			GET: () =>
				new Response(homeMarkdown(), {
					headers: { "Content-Type": "text/markdown; charset=utf-8" },
				}),
		},
	},
});
