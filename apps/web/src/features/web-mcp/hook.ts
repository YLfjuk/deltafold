import { useEffect } from "react";

/**
 * Registers the MCP server's read-only tools for agents in browsers that support WebMCP, for
 * as long as the page is open. Other browsers do not load the tools.
 */
export function useWebMcpTools() {
	useEffect(() => {
		const { modelContext } = document;

		if (modelContext === undefined) return undefined;

		const controller = new AbortController();

		void import("./register").then(({ registerTools }) =>
			registerTools(modelContext, controller.signal),
		);

		return () => controller.abort();
	}, []);
}
