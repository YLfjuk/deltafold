import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";

/** API reference pages that `api-reference workspace` generates from the packages on `main`. */
export const api = defineDocs({
	dir: ".generated/api",
	docs: {
		async: true,
		mdxOptions: applyMdxPreset(),
		postprocess: { includeProcessedMarkdown: true },
	},
});
