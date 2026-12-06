// WebMCP, from the W3C Web Machine Learning Community Group draft. Browsers that ship it expose
// `document.modelContext`. Earlier builds exposed it on `navigator`.

type ModelContextTool = {
	readonly name: string;
	readonly title?: string;
	readonly description: string;
	readonly inputSchema?: object;
	readonly execute: (
		input: object,
		options: { readonly signal: AbortSignal },
	) => Promise<unknown>;
	readonly annotations?: { readonly readOnlyHint?: boolean };
};

interface ModelContext {
	registerTool(tool: ModelContextTool, options?: { readonly signal?: AbortSignal }): unknown;
}

interface Document {
	readonly modelContext?: ModelContext;
}

interface Navigator {
	readonly modelContext?: ModelContext;
}
