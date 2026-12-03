import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";

import { remarkDropTitle } from "../remark-drop-title";

/** Frozen docs for each release. */
export const snapshots = defineDocs({
	dir: "content/snapshots",
	docs: {
		async: true,
		mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkDropTitle] }),
		postprocess: { includeProcessedMarkdown: true },
	},
});
