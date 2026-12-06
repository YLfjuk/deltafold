import { createFileRoute } from "@tanstack/react-router";

import { mcp } from "@/features/mcp";

export const Route = createFileRoute("/api/mcp")({
	server: {
		handlers: {
			ANY: ({ request }) => mcp.handler(request),
		},
	},
});
