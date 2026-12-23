import "@tanstack/react-start/server-only";

import { llms, loader } from "fumadocs-core/source";

import { documentedPackages, mountApi, shortApiLabels } from "./api";
import { dropMarkdownTitles } from "./remark-drop-title";
import { mountSnapshots } from "./snapshots";
import { api } from "./sources/api";
import { docs } from "./sources/docs";
import { snapshots } from "./sources/snapshots";
import { docsRoute } from "./urls";
import { versionNotice } from "./versions";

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
		return [`# ${page.data.title} (${page.url})`, versionNoticeText(page.url), body]
			.filter((part) => part !== undefined)
			.join("\n\n");
	},
});

/** The notice that HTML pages of older versions and `next` show in a banner. */
function versionNoticeText(url: string): string | undefined {
	const notice = versionNotice(
		source.getPages().map((page) => page.url),
		url,
	);

	if (notice === undefined) return undefined;

	const { version, latest } = notice;
	const intro =
		version === "next"
			? "> These docs describe unreleased changes."
			: `> These docs describe version ${version}.`;

	return latest === undefined
		? intro
		: `${intro} Read the [${latest.version} docs](/llms.mdx${latest.url}).`;
}
