import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";

import { siteConfig } from "@/configs/site";

/** `.md` and `.txt` files and the Markdown copies of docs pages. */
const markdownPath = /\.(md|txt)$|^\/llms\.mdx\//;

const agentLinks = [
	"- [llms.txt](/llms.txt): Every docs page and the other files for agents.",
	`- [Home](/index.md): What ${siteConfig.name} does and its packages.`,
	"",
];

function markdown(lines: ReadonlyArray<string>, status: number): Response {
	return new Response(lines.join("\n"), {
		status,
		headers: { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" },
	});
}

/**
 * Answers in the format the client reads when a page is missing: JSON under `/api`, and
 * Markdown for Markdown paths or a request that accepts Markdown. Pages without a Markdown
 * copy answer a request for one in Markdown too. Other clients keep the HTML page.
 */
const errorsForAgents = createMiddleware().server(async ({ request, pathname, next }) => {
	const result = await next();
	const { status, headers } = result.response;
	const contentType = headers.get("Content-Type");
	const acceptsMarkdown = request.headers.get("Accept")?.includes("text/markdown") ?? false;

	// The router answers a page request that does not accept HTML with a JSON 406.
	if (status === 406 && acceptsMarkdown) {
		return markdown(
			[
				"# No Markdown copy",
				"",
				`\`${pathname}\` has no Markdown copy. Request it as HTML, or start from the files below.`,
				"",
				...agentLinks,
			],
			406,
		);
	}

	const isBare404 =
		status === 404 && (contentType === null || contentType.startsWith("text/html"));

	if (!isBare404) return result;

	if (pathname.startsWith("/api/")) {
		return Response.json(
			{
				error: {
					code: "not-found",
					message: `No endpoint at ${pathname}.`,
					hint: "The MCP server is at /api/mcp. /llms.txt lists the docs and the other files for agents.",
				},
			},
			{ status: 404 },
		);
	}

	if (!acceptsMarkdown && !markdownPath.test(pathname)) return result;

	return markdown(
		[
			"# Not found",
			"",
			`${siteConfig.name} has no page at \`${pathname}\`. It may have moved to another version of the docs.`,
			"",
			...agentLinks,
		],
		404,
	);
});

export const startInstance = createStart(() => ({
	requestMiddleware: [
		// Start applies this to server functions by default, until a start instance sets its own list.
		createCsrfMiddleware({ filter: (context) => context.handlerType === "serverFn" }),
		errorsForAgents,
	],
}));
