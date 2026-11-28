import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ChangelogTimeline, loadTimeline } from "@/features/changelog";
import { SiteLayout } from "@/layouts/site";
import { seo } from "@/lib/seo";

const description = "Every release of every deltafold package, newest first.";

export const Route = createFileRoute("/changelog")({
	loader: () => loadTimeline(),
	// Changelogs change only with a new build.
	staleTime: Infinity,
	head: () => seo({ title: `Changelog | ${siteConfig.name}`, description, path: "/changelog" }),
	component: Page,
});

function Page() {
	const entries = Route.useLoaderData();

	return (
		<SiteLayout>
			<div className={"mx-auto w-full max-w-3xl px-4 py-16 sm:px-6"}>
				<header className={"mb-6 border-b pb-6"}>
					<h1 className={"text-3xl font-bold tracking-tight"}>Changelog</h1>
					<p className={"mt-2 text-muted-foreground"}>{description}</p>
				</header>
				<ChangelogTimeline entries={entries} />
			</div>
		</SiteLayout>
	);
}
