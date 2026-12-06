import { afterAll, describe, expect, it } from "vite-plus/test";

import { mcp, mcpRoute } from "@/features/mcp";

const protocolVersion = "2025-06-18";

const post = (body: object, headers: Record<string, string> = {}) =>
	mcp.handler(
		new Request(`http://localhost${mcpRoute}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
			body: JSON.stringify(body),
		}),
	);

afterAll(() => mcp.dispose());

describe("mcp", () => {
	it("returns the migration guide between two versions", async () => {
		const initialized = await post({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion,
				capabilities: {},
				clientInfo: { name: "test", version: "1" },
			},
		});
		const session = initialized.headers.get("mcp-session-id") ?? "";
		const headers = { "mcp-session-id": session, "mcp-protocol-version": protocolVersion };

		expect(await initialized.json()).toMatchObject({
			result: { serverInfo: { name: "deltafold" } },
		});

		await post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers);
		const called = await post(
			{
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: {
					name: "get_migration_guide",
					arguments: {
						package: "example",
						from: "1.0.0",
						to: "2.0.0",
						policy: "lowest-cost",
					},
				},
			},
			headers,
		);

		expect(await called.json()).toMatchObject({
			result: {
				isError: false,
				structuredContent: { package: "@acme/widgets", direction: "upgrade" },
			},
		});
	});
});
