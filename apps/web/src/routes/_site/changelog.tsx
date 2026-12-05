import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Changelog, loadTimeline } from "@/pages/changelog";

const description = `Every release of every ${siteConfig.name} package, newest first.`;

export const Route = createFileRoute("/_site/changelog")({
	loader: () => loadTimeline(),
	// Changelogs change only with a new build.
	staleTime: Infinity,
	head: (): ReturnType<typeof seo> =>
		seo({ title: `Changelog | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

function Page() {
	const entries = Route.useLoaderData();

	return <Changelog description={description} entries={entries} />;
}
