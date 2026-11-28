import { llms, loader } from "fumadocs-core/source";
import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";

import { remarkDropTitle } from "./remark-drop-title";
import { mountSnapshots } from "./snapshots";
import { docsRoute } from "./urls";

const docs = defineDocs({
	dir: "content/docs",
	docs: {
		async: true,
		// Inline, so the macro removes the build-only plugins from the browser bundle.
		// remarkDropTitle runs after `<include>` has inlined other files.
		mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkDropTitle] }),
		postprocess: { includeProcessedMarkdown: true },
	},
});

const snapshots = defineDocs({
	dir: "content/snapshots",
	docs: {
		async: true,
		mdxOptions: applyMdxPreset({ remarkPlugins: (plugins) => [...plugins, remarkDropTitle] }),
		postprocess: { includeProcessedMarkdown: true },
	},
});

export const source = loader({
	source: {
		docs: docs.toFumadocsSource(),
		snapshots: mountSnapshots(snapshots.toFumadocsSource()),
	},
	baseUrl: docsRoute,
});

export const docsLlms = llms(source, {
	// The /llms.mdx route serves each page as Markdown. Sections get no llms-full.txt of their own.
	renderUrl: (item) => `/llms.mdx${item.url.replace(/\.md$/, "")}`,
	section: () => false,
	renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText("processed")}`,
});
