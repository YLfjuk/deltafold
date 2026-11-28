import { llms, loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

import { mountSnapshots } from "./snapshots";
import { docsRoute } from "./urls";

const docs = defineDocs({
	dir: "content/docs",
	docs: {
		async: true,
		postprocess: { includeProcessedMarkdown: true },
	},
});

const snapshots = defineDocs({
	dir: "content/snapshots",
	docs: {
		async: true,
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
