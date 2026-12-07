import { Effect, Layer, Option } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { DocsCatalog, makeMcp, mcpRoute } from "@/features/mcp";

const page = {
	url: "/docs/getting-started",
	title: "Getting started",
	description: "Install deltafold.",
	markdown: "# Getting started",
};

const mcp = makeMcp(
	Layer.succeed(DocsCatalog)({
		search: (query) =>
			Effect.succeed(
				Array.from({ length: 12 }, (_, index) => ({
					url: `/docs/getting-started#${query}-${index}`,
					type: "heading" as const,
					content: `${query} ${index}`,
				})),
			),
		page: (path) => Effect.succeed(path === page.url ? Option.some(page) : Option.none()),
		resources: [
			{
				path: "/docs/packages/deltafold/versions/next/llms.txt",
				name: "deltafold next docs index",
				description: "The pages of the deltafold next docs.",
				text: Effect.succeed("# deltafold next"),
			},
		],
	}),
);

const meta = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
};

/** Sends a request the way a 2026-07-28 client does, with no session. */
async function send(method: string, params: object, name?: string) {
	const response = await mcp.handler(
		new Request(`http://localhost${mcpRoute}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": method,
				...(name === undefined ? {} : { "mcp-name": name }),
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method,
				params: { _meta: meta, ...params },
			}),
		}),
	);

	return response.json();
}

function callTool(name: string, args: object) {
	return send("tools/call", { name, arguments: args }, name);
}

afterAll(() => mcp.dispose());

describe("mcp", () => {
	it("returns the migration guide between two versions as structured content", async () => {
		expect(
			await callTool("get_migration_guide", {
				package: "example",
				from: "1.0.0",
				to: "2.0.0",
				policy: "prefer-shortcuts",
			}),
		).toMatchObject({
			result: {
				isError: false,
				structuredContent: {
					package: "@acme/widgets",
					direction: "upgrade",
					route: "1.0.0>[1-to-2]>2.0.0",
				},
			},
		});
	});

	it("returns a failure as a tool error whose text is a JSON code and message", async () => {
		const { result } = await callTool("get_migration_guide", {
			package: "nope",
			from: "1.0.0",
			to: "2.0.0",
		});

		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
		expect(JSON.parse(result.content[0].text)).toEqual({
			code: "unknown-package",
			message: 'Unknown package "nope". Known packages: deltafold, example.',
		});
	});

	it("returns at most ten search results", async () => {
		const { result } = await callTool("search_docs", { query: "plan" });

		expect(result.structuredContent.results).toHaveLength(10);
		expect(result.structuredContent.results[0]).toEqual({
			url: "/docs/getting-started#plan-0",
			type: "heading",
			content: "plan 0",
		});
	});

	it("rejects a query over 200 characters before searching", async () => {
		const { result } = await callTool("search_docs", { query: "a".repeat(201) });

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("at most 200");
	});

	it.each([
		"/docs/getting-started",
		"/docs/getting-started/",
		"/docs/getting-started.md",
		"/llms.mdx/docs/getting-started",
		"https://example.com/docs/getting-started#install",
	])("returns the page at %s as Markdown", async (path) => {
		const { result } = await callTool("get_page", { path });

		expect(result.structuredContent).toEqual(page);
	});

	it("reports a missing page as a not-found tool error", async () => {
		const { result } = await callTool("get_page", { path: "/docs/nope" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text)).toMatchObject({ code: "not-found" });
	});

	it("reports a malformed URL as an invalid-path tool error", async () => {
		const { result } = await callTool("get_page", { path: "https://" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text)).toMatchObject({ code: "invalid-path" });
	});

	it("lists and reads the catalog's resources", async () => {
		const { result: list } = await send("resources/list", {});
		const [resource] = list.resources;

		expect(resource).toMatchObject({
			name: "deltafold next docs index",
			mimeType: "text/markdown",
		});
		expect(resource.uri).toMatch(/\/docs\/packages\/deltafold\/versions\/next\/llms\.txt$/);

		const { result: read } = await send("resources/read", { uri: resource.uri }, resource.uri);

		expect(read.contents).toEqual([
			{ uri: resource.uri, mimeType: "text/markdown", text: "# deltafold next" },
		]);
	});
});
