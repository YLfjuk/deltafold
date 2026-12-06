import { describe, expect, it } from "vite-plus/test";

import { agentErrorResponse } from "@/features/agent-errors";

const refused = () =>
	Response.json({ error: "Only HTML requests are supported here" }, { status: 406 });
const missingPage = () =>
	new Response("<html></html>", {
		status: 404,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});

function respond(pathname: string, accept: string, response: Response) {
	return agentErrorResponse(
		new Request(`https://example.com${pathname}`, { headers: { Accept: accept } }),
		pathname,
		response,
	);
}

describe("agentErrorResponse", () => {
	it("answers a missing endpoint with a JSON 404, even after Start refuses the request", async () => {
		for (const response of [refused(), missingPage(), new Response(null, { status: 404 })]) {
			const result = respond("/api/no-such-endpoint", "application/json", response);

			expect(result?.status).toBe(404);
			await expect(result?.json()).resolves.toMatchObject({ error: { code: "not-found" } });
		}
	});

	it("answers a missing Markdown path with a Markdown 404", async () => {
		const result = respond("/docs/missing.md", "text/markdown", refused());

		expect(result?.status).toBe(404);
		expect(result?.headers.get("Content-Type")).toContain("text/markdown");
		await expect(result?.text()).resolves.toContain("# Not found");
	});

	it("answers a missing page requested as Markdown with a Markdown 404", () => {
		expect(respond("/missing", "text/markdown, text/html", missingPage())?.status).toBe(404);
	});

	it("answers a page without a Markdown copy with a Markdown 406", async () => {
		const result = respond("/about", "text/markdown", refused());

		expect(result?.status).toBe(406);
		await expect(result?.text()).resolves.toContain("# No Markdown copy");
	});

	it("keeps the response for HTML clients and for a refused Markdown request", () => {
		expect(respond("/missing", "text/html", missingPage())).toBeUndefined();
		expect(respond("/about", "application/json", refused())).toBeUndefined();
		expect(respond("/missing", "text/html, text/markdown;q=0", missingPage())).toBeUndefined();
	});

	it("keeps successful responses", () => {
		expect(respond("/about", "text/markdown", new Response("ok"))).toBeUndefined();
	});
});
