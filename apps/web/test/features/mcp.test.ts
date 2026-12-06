import { afterAll, describe, expect, it } from "vite-plus/test";

import { mcp, mcpRoute } from "@/features/mcp";

const meta = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
};

/** Calls a tool the way a 2026-07-28 client does, with no session. */
async function callTool(name: string, args: object) {
	const response = await mcp.handler(
		new Request(`http://localhost${mcpRoute}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": "tools/call",
				"mcp-name": name,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { _meta: meta, name, arguments: args },
			}),
		}),
	);

	return response.json();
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
});
