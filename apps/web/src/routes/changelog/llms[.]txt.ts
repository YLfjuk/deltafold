import { createFileRoute } from "@tanstack/react-router";

import { changelogIndex } from "@/features/agent-files";

export const Route = createFileRoute("/changelog/llms.txt")({
	server: {
		handlers: {
			GET: () =>
				new Response(changelogIndex(), {
					headers: { "Content-Type": "text/plain; charset=utf-8" },
				}),
		},
	},
});
