import { siteConfig } from "@/configs/site";
import { acceptsMarkdown } from "@/core/accept";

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
 * The response for a missing path in the format the client reads: JSON under `/api`, and
 * Markdown for Markdown paths or a request that accepts Markdown. Returns undefined to keep
 * `response`, as for HTML clients.
 */
export function agentErrorResponse(
	request: Request,
	pathname: string,
	response: Response,
): Response | undefined {
	const { status, headers } = response;
	const contentType = headers.get("Content-Type");
	const wantsMarkdown = acceptsMarkdown(request.headers.get("Accept"));
	const isBare404 =
		status === 404 && (contentType === null || contentType.startsWith("text/html"));
	// Start answers a request that does not accept HTML with a 406 before it matches page
	// routes, so a 406 can also mean that nothing exists at the path.
	const isRefused = status === 406;

	if (!isBare404 && !isRefused) return undefined;

	// Only server routes answer these paths, and they answered before Start's refusal.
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

	if (markdownPath.test(pathname) || (isBare404 && wantsMarkdown)) {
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
	}

	if (isRefused && wantsMarkdown) {
		return markdown(
			[
				"# No Markdown copy",
				"",
				`\`${pathname}\` has no Markdown copy. If the page exists, request it as HTML, or start from the files below.`,
				"",
				...agentLinks,
			],
			406,
		);
	}

	return undefined;
}
