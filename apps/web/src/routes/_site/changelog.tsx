import { createFileRoute } from "@tanstack/react-router";

import { pageMeta, siteConfig } from "@/configs/site";
import { siteOgImage } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Changelog, loadTimeline } from "@/pages/changelog";

export const Route = createFileRoute("/_site/changelog")({
	loader: () => loadTimeline(),
	// Changelogs change only with a new build.
	staleTime: Infinity,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `${pageMeta.changelog.title} | ${siteConfig.name}`,
			description: pageMeta.changelog.description,
			path: Route.to,
			image: {
				path: siteOgImage.changelog,
				alt: `${pageMeta.changelog.title} | ${siteConfig.name}`,
			},
		}),
	component: Page,
});

function Page() {
	const entries = Route.useLoaderData();

	return <Changelog description={pageMeta.changelog.description} entries={entries} />;
}
