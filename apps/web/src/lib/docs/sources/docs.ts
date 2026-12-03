import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";

import { remarkDropTitle } from "../remark-drop-title";

/** The live docs, which describe `next`. */
export const docs = defineDocs({
	dir: "content/docs",
	docs: {
		async: true,
		// Inline, so the macro removes the build-only plugins from the browser bundle.
		// remarkDropTitle runs after `<include>` has inlined other files.
		mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkDropTitle] }),
		postprocess: { includeProcessedMarkdown: true },
	},
});
