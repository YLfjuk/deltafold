import { useEffect } from "react";

import type * as UpgradeGuide from "@/features/upgrade-guide";

/** The most search results one call returns, as on the MCP server. */
const searchLimit = 10;

type SearchResult = { url: string; type: string; content: string };

function isSearchResult(value: unknown): value is SearchResult {
	return (
		typeof value === "object" &&
		value !== null &&
		"url" in value &&
		typeof value.url === "string" &&
		"type" in value &&
		typeof value.type === "string" &&
		"content" in value &&
		typeof value.content === "string"
	);
}

function stringField(input: object, key: string): string | undefined {
	const value: unknown = Reflect.get(input, key);
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

const searchDocs: ModelContextTool = {
	name: "search_docs",
	title: "Search docs",
	description: `Search the docs of this site. Returns up to ${searchLimit} matching pages, headings, and passages with their URLs.`,
	inputSchema: {
		type: "object",
		properties: { query: { type: "string", description: "The words to search for." } },
		required: ["query"],
	},
	annotations: { readOnlyHint: true },
	execute: async (input, { signal }) => {
		const query = stringField(input, "query");

		if (query === undefined)
			return { error: { code: "invalid-input", message: "query is required." } };

		const response = await fetch(`/api/search?query=${encodeURIComponent(query)}`, { signal });
		const body: unknown = await response.json();
		const results = Array.isArray(body) ? body.filter(isSearchResult) : [];

		return {
			results: results
				.slice(0, searchLimit)
				.map(({ url, type, content }) => ({ url, type, content })),
		};
	},
};

function migrationGuideTool(guide: typeof UpgradeGuide): ModelContextTool {
	const { findGuidePackage, guidePackages, routePolicies, upgradeGuide } = guide;

	return {
		name: "get_migration_guide",
		title: "Get migration guide",
		description:
			"Resolve the upgrade or downgrade plan between two versions of a package and return its guide as Markdown.",
		inputSchema: {
			type: "object",
			properties: {
				package: {
					type: "string",
					enum: guidePackages.map((entry) => entry.id),
					description: "The package.",
				},
				from: { type: "string", description: "The installed version." },
				to: { type: "string", description: "The target version." },
				policy: {
					type: "string",
					enum: routePolicies,
					description: "Picks one route when several connect the versions.",
				},
				route: {
					type: "string",
					description:
						"A route identifier from an unresolvable error that lists several routes. Selects that route.",
				},
			},
			required: ["package", "from", "to"],
		},
		annotations: { readOnlyHint: true },
		execute: async (input) => {
			const id = stringField(input, "package") ?? "";
			const from = stringField(input, "from");
			const to = stringField(input, "to");
			const route = stringField(input, "route");
			const policy = routePolicies.find((known) => known === stringField(input, "policy"));
			const entry = findGuidePackage(id);

			if (entry === undefined) {
				return {
					error: {
						code: "unknown-package",
						message: `Unknown package "${id}". Known packages: ${guidePackages.map((known) => known.id).join(", ")}.`,
					},
				};
			}

			if (from === undefined || to === undefined) {
				return { error: { code: "invalid-input", message: "from and to are required." } };
			}

			const result = upgradeGuide(entry, {
				from,
				to,
				...(policy === undefined ? {} : { policy }),
				...(route === undefined ? {} : { route }),
			});

			if (result._tag === "Failure") {
				return { error: { code: "unresolvable", message: result.failure.message } };
			}

			const { html: _html, ...plan } = result.success;
			return plan;
		},
	};
}

/**
 * Registers read-only tools for agents in browsers that support WebMCP, for as long as the
 * page is open. Other browsers are unaffected.
 */
export function useWebMcpTools() {
	useEffect(() => {
		const modelContext = document.modelContext ?? navigator.modelContext;

		if (modelContext === undefined) return undefined;

		const controller = new AbortController();
		const register = (tool: ModelContextTool) =>
			// A browser may refuse tools, for example when the user turned them off.
			Promise.resolve(modelContext.registerTool(tool, { signal: controller.signal })).catch(
				() => {},
			);

		void register(searchDocs);
		// Only browsers with WebMCP load the guide code, and only after the page is interactive.
		void import("@/features/upgrade-guide").then((guide) => {
			if (!controller.signal.aborted) void register(migrationGuideTool(guide));
		});

		return () => controller.abort();
	}, []);
}
