import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";

import { agentErrorResponse } from "@/features/agent-errors";

const errorsForAgents = createMiddleware().server(async ({ request, pathname, next }) => {
	const result = await next();
	return (await agentErrorResponse(request, pathname, result.response)) ?? result;
});

export const startInstance = createStart(() => ({
	requestMiddleware: [
		// Start applies this to server functions by default, until a start instance sets its own list.
		createCsrfMiddleware({ filter: (context) => context.handlerType === "serverFn" }),
		errorsForAgents,
	],
}));
