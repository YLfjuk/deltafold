import { createServerFn } from "@tanstack/react-start";
import { createCssVariablesTheme, createHighlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

import { siteConfig } from "@/configs/site";
import { examples } from "./examples";
import type { Example, Panel } from "./examples";

export type HighlightedPanel = Panel & { readonly html: string };

export type HighlightedExample = Omit<Example, "input" | "output"> & {
	readonly input: HighlightedPanel;
	readonly output: HighlightedPanel;
};

// Token colors come from CSS variables, so app.css themes them with the rest of the site.
const theme = createCssVariablesTheme({ name: siteConfig.name, variablePrefix: "--shiki-" });

/** Highlights the showcase on the server. The prerendered homepage ships HTML, not Shiki. */
export const highlightExamples = createServerFn({ method: "GET" }).handler(async () => {
	const highlighter = await createHighlighter({
		themes: [theme],
		langs: ["ts", "md"],
		engine: createJavaScriptRegexEngine(),
	});

	const highlight = (panel: Panel): HighlightedPanel => ({
		...panel,
		html: highlighter.codeToHtml(panel.code, {
			lang: panel.language,
			theme,
			transformers: [
				{
					// Fumadocs restyles every `.shiki` block for its own dual themes.
					pre(node) {
						node.properties = {};
					},
				},
			],
		}),
	});

	try {
		return examples.map((example): HighlightedExample => ({
			...example,
			input: highlight(example.input),
			output: highlight(example.output),
		}));
	} finally {
		highlighter.dispose();
	}
});
