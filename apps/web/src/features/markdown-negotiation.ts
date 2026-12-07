import { acceptsMarkdown } from "@/core/accept";
import { notFoundMarkdown } from "@/features/agent-errors";

/** The Markdown copies of the pages that answer a request for Markdown. */
export type MarkdownCopies = {
	readonly home: () => string;
	/** Resolves to undefined when no docs page exists at `slugs`. */
	readonly docsPage: (slugs: ReadonlyArray<string>) => Promise<string | undefined>;
};

/**
 * Docs pages, with or without a trailing slash. The `.md` and `.txt` files under `/docs` keep
 * their own routes, which redirect a trailing slash. The Vercel routes in vite.config.ts
 * match the same paths.
 */
const docsPagePath = /^\/docs(?:\/(?!.*\.(?:md|txt)\/*$)(.*?))?\/?$/;

function markdown(body: string): Response {
	return new Response(body, {
		headers: { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" },
	});
}

async function markdownCopy(
	pathname: string,
	copies: MarkdownCopies,
): Promise<Response | undefined> {
	if (pathname === "/") return markdown(copies.home());

	const match = docsPagePath.exec(pathname);

	if (match === null) return undefined;

	const slugs = match[1]?.split("/").filter((slug) => slug.length > 0) ?? [];
	const body = await copies.docsPage(slugs);

	return body === undefined ? notFoundMarkdown(pathname) : markdown(body);
}

/**
 * Answers a `GET` or `HEAD` request that accepts Markdown with the Markdown copy of the home
 * page or a docs page. Returns undefined for other requests, which keep their HTML.
 */
export async function negotiateMarkdown(
	request: Request,
	pathname: string,
	copies: MarkdownCopies,
): Promise<Response | undefined> {
	const { method, headers } = request;
	const isRead = method === "GET" || method === "HEAD";

	if (!isRead || !acceptsMarkdown(headers.get("Accept"))) return undefined;

	const response = await markdownCopy(pathname, copies);

	if (response === undefined || method === "GET") return response;

	return new Response(undefined, { status: response.status, headers: response.headers });
}
