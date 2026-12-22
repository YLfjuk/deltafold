import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";

import { agentErrorResponse } from "@/features/agent-errors";
import { homeMarkdown } from "@/features/agent-files";
import { negotiateMarkdown } from "@/features/markdown-negotiation";
import { docsPageMarkdown } from "@/lib/docs/server";

// Start refuses a request for Markdown before it matches page routes, so the Markdown copies
// of pages are served here.
const markdownForAgents = createMiddleware().server(
	async ({ request, pathname, next }) =>
		(await negotiateMarkdown(request, pathname, {
			home: homeMarkdown,
			docsPage: docsPageMarkdown,
		})) ?? next(),
);

const errorsForAgents = createMiddleware().server(async ({ request, pathname, next }) => {
	const result = await next();
	return (await agentErrorResponse(request, pathname, result.response)) ?? result;
});

export const startInstance = createStart(() => ({
	requestMiddleware: [
		// Start applies this to server functions by default, until a start instance sets its own list.
		createCsrfMiddleware({ filter: (context) => context.handlerType === "serverFn" }),
		markdownForAgents,
		errorsForAgents,
	],
}));
