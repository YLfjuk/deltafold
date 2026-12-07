import { describe, expect, it } from "vite-plus/test";

import type { MarkdownCopies } from "@/features/markdown-negotiation";
import { negotiateMarkdown } from "@/features/markdown-negotiation";

const requested: Array<ReadonlyArray<string>> = [];

const copies: MarkdownCopies = {
	home: () => "# deltafold",
	docsPage: (slugs) => {
		requested.push(slugs);

		const path = slugs.join("/");
		return Promise.resolve(
			path === "" || path === "getting-started" ? `# Page ${path}` : undefined,
		);
	},
};

function negotiate(pathname: string, accept: string, method = "GET") {
	return negotiateMarkdown(
		new Request(`https://example.com${pathname}`, { method, headers: { Accept: accept } }),
		pathname,
		copies,
	);
}

async function read(response: Response | undefined) {
	return {
		status: response?.status,
		contentType: response?.headers.get("Content-Type"),
		vary: response?.headers.get("Vary"),
		body: await response?.text(),
	};
}

function markdown(status: number, body: string) {
	return {
		status,
		contentType: "text/markdown; charset=utf-8",
		vary: "Accept",
		body: expect.stringContaining(body),
	};
}

describe("negotiateMarkdown", () => {
	it.each(["text/markdown", "text/markdown, text/html"])(
		"answers the home page with its Markdown copy for %s",
		async (accept) => {
			expect(await read(await negotiate("/", accept))).toEqual(markdown(200, "# deltafold"));
		},
	);

	it.each([
		["/docs", ""],
		["/docs/", ""],
		["/docs/getting-started", "getting-started"],
		["/docs/getting-started/", "getting-started"],
	])("answers %s with the docs page's Markdown copy", async (pathname, path) => {
		expect(await read(await negotiate(pathname, "text/markdown"))).toEqual(
			markdown(200, `# Page ${path}`),
		);
	});

	it("passes the page slugs without empty segments", async () => {
		requested.length = 0;
		await negotiate("/docs/packages/deltafold/", "text/markdown");

		expect(requested).toEqual([["packages", "deltafold"]]);
	});

	it("answers a missing docs page with a Markdown 404", async () => {
		expect(await read(await negotiate("/docs/does-not-exist", "text/markdown"))).toEqual(
			markdown(404, "# Not found"),
		);
	});

	it("answers HEAD with the headers and no body", async () => {
		for (const pathname of ["/", "/docs/getting-started"]) {
			expect(await read(await negotiate(pathname, "text/markdown", "HEAD"))).toEqual({
				...markdown(200, ""),
				body: "",
			});
		}

		const missing = await negotiate("/docs/does-not-exist", "text/markdown", "HEAD");

		expect(missing?.status).toBe(404);
		await expect(missing?.text()).resolves.toBe("");
	});

	it("leaves requests that do not accept Markdown to the HTML pages", async () => {
		await expect(negotiate("/", "text/html")).resolves.toBeUndefined();
		await expect(negotiate("/docs/getting-started", "*/*")).resolves.toBeUndefined();
		await expect(
			negotiate("/docs/getting-started", "text/html, text/markdown;q=0"),
		).resolves.toBeUndefined();
	});

	it.each([
		"/docs/llms.txt",
		"/docs/packages/deltafold/versions/next/llms.txt",
		"/docs/packages/deltafold/versions/next/llms-full.txt",
		"/docs/getting-started.md",
		"/docs/getting-started.md/",
		"/docs/llms.txt/",
		"/docsets",
		"/about",
		"/index.md",
		"/llms.mdx/docs/getting-started",
		"/api/mcp",
	])("leaves %s to its own route", async (pathname) => {
		await expect(negotiate(pathname, "text/markdown")).resolves.toBeUndefined();
	});

	it("leaves methods other than GET and HEAD to their routes", async () => {
		await expect(negotiate("/", "text/markdown", "POST")).resolves.toBeUndefined();
		await expect(negotiate("/api/mcp", "text/markdown", "POST")).resolves.toBeUndefined();
	});
});
