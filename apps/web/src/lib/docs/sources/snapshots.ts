import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";

import { remarkDropTitle } from "../remark-drop-title";

export const snapshots = defineDocs({
	dir: "content/snapshots",
	docs: {
		mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkDropTitle] }),
	},
});
