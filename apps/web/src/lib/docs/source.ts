import { llms, loader } from "fumadocs-core/source";

import { documentedPackages, mountApi, shortApiLabels } from "./api";
import { dropMarkdownTitles } from "./remark-drop-title";
import { mountSnapshots } from "./snapshots";
import { api } from "./sources/api";
import { docs } from "./sources/docs";
import { snapshots } from "./sources/snapshots";
import { docsRoute } from "./urls";
import { isNextPage, latestRelease } from "./versions";

const docsSource = docs.toFumadocsSource();

export const source = loader({
	source: {
		docs: docsSource,
		snapshots: mountSnapshots(snapshots.toFumadocsSource()),
		api: mountApi(api.toFumadocsSource(), documentedPackages(docsSource)),
	},
	baseUrl: docsRoute,
	plugins: [shortApiLabels],
});

export const docsLlms = llms(source, {
	// The /llms.mdx route serves each page as Markdown. Links to a heading keep the HTML page,
	// since the Markdown copy has no anchors.
	renderUrl: (item) =>
		item.url.includes("#") || item.url.endsWith(".txt")
			? item.url
			: `/llms.mdx${item.url.replace(/\.md$/, "")}`,
	// Each docs version gets its own llms-full.txt.
	section: (folder) => folder.root === "version",
	renderPage: async (page) => {
		const body = dropMarkdownTitles(await page.data.getText("processed"));
		return [`# ${page.data.title} (${page.url})`, unreleasedNotice(page.url), body]
			.filter((part) => part !== undefined)
			.join("\n\n");
	},
});

/** The warning that HTML `next` pages show in a banner, with a link to the released page once one exists. */
function unreleasedNotice(url: string): string | undefined {
	if (!isNextPage(url)) return undefined;

	const release = latestRelease(
		source.getPages().map((page) => page.url),
		url,
	);
	const notice = "> These docs describe unreleased changes.";

	return release === undefined
		? notice
		: `${notice} Read the ${release.version} docs at /llms.mdx${release.url}.`;
}
