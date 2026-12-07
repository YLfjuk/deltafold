import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Changelog, loadTimeline } from "@/pages/changelog";

const title = "Changelog";
const description = `Every release of every ${siteConfig.name} package, newest first.`;

export const Route = createFileRoute("/_site/changelog")({
	loader: () => loadTimeline(),
	// Changelogs change only with a new build.
	staleTime: Infinity,
	staticData: {
		og: {
			title,
			description,
			badges: [
				{ label: title, tone: "amber" },
				{ label: "All packages", tone: "indigo" },
			],
			footerLabel: "Release timeline",
			footerTone: "output",
			visual: "changelog",
		},
	},
	head: ({ match }) =>
		seo({
			title: `${title} | ${siteConfig.name}`,
			description,
			path: match.fullPath,
			image: { path: ogImageUrl(match.fullPath), alt: `${title} | ${siteConfig.name}` },
		}),
	component: Page,
});

function Page() {
	const entries = Route.useLoaderData();

	return <Changelog description={description} entries={entries} />;
}
