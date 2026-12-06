import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { docsPackages, latestSnapshot } from "@/lib/docs";
import { seo, softwareApplicationJsonLd, websiteJsonLd } from "@/lib/seo";
import { highlightExamples, Home } from "@/pages/home";

export const Route = createFileRoute("/_site/")({
	loader: () => highlightExamples(),
	// The examples are fixed at build time.
	staleTime: Infinity,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: siteConfig.name,
			description: siteConfig.description,
			path: Route.to,
			markdownPath: "/index.md",
			jsonLd: [
				websiteJsonLd(),
				softwareApplicationJsonLd(
					docsPackages.map(({ folder, name, description }) => ({
						folder,
						name,
						description,
						published: latestSnapshot(folder) !== undefined,
					})),
				),
			],
		}),
	component: Page,
});

function Page() {
	const examples = Route.useLoaderData();

	return <Home examples={examples} />;
}
