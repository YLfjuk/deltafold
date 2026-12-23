import { createFileRoute } from "@tanstack/react-router";

import { docsLlms } from "@/lib/docs/server";

export const Route = createFileRoute("/llms-full.txt")({
	server: {
		handlers: {
			GET: async ({ request }) =>
				(await docsLlms.serve(new URL(request.url).pathname)) ??
				new Response(undefined, { status: 404 }),
		},
	},
});
