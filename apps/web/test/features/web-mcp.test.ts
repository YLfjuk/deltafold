import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { registerTools } from "@/features/web-mcp/register";
import type { ToolRegistry } from "@/features/web-mcp/register";

const registered = new Map<string, WebMCP.ModelContextTool>();

const modelContext: ToolRegistry = {
	async registerTool(tool: WebMCP.ModelContextTool) {
		registered.set(tool.name, tool);
	},
};

function call(name: string, input: Record<string, unknown>) {
	const tool = registered.get(name);

	if (tool === undefined) throw new Error(`${name} is not registered`);

	return tool.execute(input, { signal: new AbortController().signal });
}

beforeAll(() => registerTools(modelContext, new AbortController().signal));

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("registerTools", () => {
	it("registers the MCP server's tools as read-only", () => {
		expect([...registered.keys()]).toEqual([
			"list_packages",
			"get_migration_guide",
			"search_docs",
			"get_page",
		]);
		expect(registered.get("search_docs")).toMatchObject({
			title: "Search docs",
			annotations: { readOnlyHint: true },
			inputSchema: { type: "object", required: ["query"] },
		});
	});

	it("searches through the site's search API", async () => {
		const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
			Promise.resolve(
				Response.json([{ id: "1", url: "/docs/a", type: "page", content: "A" }]),
			),
		);
		vi.stubGlobal("fetch", fetch);

		await expect(call("search_docs", { query: "plan" })).resolves.toEqual({
			results: [{ url: "/docs/a", type: "page", content: "A" }],
		});
		expect(fetch).toHaveBeenCalledWith("/api/search?query=plan", {
			signal: expect.any(AbortSignal),
		});
	});

	it("reads a page's Markdown copy", async () => {
		vi.stubGlobal("fetch", () =>
			Promise.resolve(new Response("# Getting started (/docs/getting-started)\n\nBody")),
		);

		await expect(call("get_page", { path: "/docs/getting-started.md" })).resolves.toEqual({
			url: "/docs/getting-started",
			title: "Getting started",
			markdown: "# Getting started (/docs/getting-started)\n\nBody",
		});
	});

	it("returns tool failures and invalid input as errors", async () => {
		vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 404 })));

		await expect(call("get_page", { path: "/docs/missing" })).resolves.toMatchObject({
			error: { code: "not-found" },
		});
		await expect(call("search_docs", {})).resolves.toMatchObject({
			error: { code: "invalid-input" },
		});
	});

	it("rejects the call when the site fails, rather than reporting a missing page", async () => {
		vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 503 })));

		await expect(call("get_page", { path: "/docs/getting-started" })).rejects.toThrow("503");
		await expect(call("search_docs", { query: "plan" })).rejects.toThrow("503");
	});
});
