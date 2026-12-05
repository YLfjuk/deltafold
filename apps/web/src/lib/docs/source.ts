import { llms, loader } from "fumadocs-core/source";

import { dropMarkdownTitles } from "./remark-drop-title";
import { mountSnapshots } from "./snapshots";
import { docs } from "./sources/docs";
import { snapshots } from "./sources/snapshots";
import { docsRoute } from "./urls";
import { latestRelease } from "./versions";

export const source = loader({
	source: {
		docs: docs.toFumadocsSource(),
		snapshots: mountSnapshots(snapshots.toFumadocsSource()),
	},
	baseUrl: docsRoute,
});

export const docsLlms = llms(source, {
	// The /llms.mdx route serves each page as Markdown. Sections get no llms-full.txt of their own.
	// Links to a heading keep the HTML page, since the Markdown copy has no anchors.
	renderUrl: (item) =>
		item.url.includes("#") ? item.url : `/llms.mdx${item.url.replace(/\.md$/, "")}`,
	section: () => false,
	renderPage: async (page) => {
		const body = dropMarkdownTitles(await page.data.getText("processed"));
		return [`# ${page.data.title} (${page.url})`, unreleasedNotice(page.url), body]
			.filter((part) => part !== undefined)
			.join("\n\n");
	},
});

/** The warning that HTML `next` pages show in a banner, with a link to the released page. */
function unreleasedNotice(url: string): string | undefined {
	const release = latestRelease(
		source.getPages().map((page) => page.url),
		url,
	);

	if (release === undefined) return undefined;

	return `> These docs describe unreleased changes. Read the ${release.version} docs at /llms.mdx${release.url}.`;
}
