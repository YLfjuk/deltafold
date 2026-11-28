import type { ChangelogEntry } from "@fumadocs/changelog";
import { createServerFn } from "@tanstack/react-start";
import { Markdown } from "fumadocs-core/content/md";
import { remarkGfm } from "fumadocs-core/mdx-plugins/remark-gfm";
import { renderToStaticMarkup } from "react-dom/server";

import { collectReleases, packageChangelogUrl } from "./releases";

/** A changelog entry whose Markdown `content` is already rendered to `html`. */
export type TimelineEntry = Omit<ChangelogEntry, "content"> & { readonly html: string };

const changelogs = import.meta.glob<string>("../../../../../packages/*/CHANGELOG.md", {
	query: "?raw",
	import: "default",
	eager: true,
});

/** Releases from every package changelog, rendered to HTML on the server. */
export const loadTimeline = createServerFn({ method: "GET" }).handler(() =>
	Promise.all(
		collectReleases(Object.values(changelogs)).map(async (release): Promise<TimelineEntry> => ({
			id: release.id,
			title: `${release.name} ${release.version}`,
			date: new Date(`${release.date}T00:00:00Z`),
			url: packageChangelogUrl(release),
			// `Markdown` resolves to plain elements, which render without Suspense.
			html: renderToStaticMarkup(
				await Markdown({ remarkPlugins: [remarkGfm], children: release.content }),
			),
		})),
	),
);
