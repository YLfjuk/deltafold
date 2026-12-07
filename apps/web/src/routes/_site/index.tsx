import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { docsPackages, latestSnapshot } from "@/lib/docs";
import { ogImageUrl } from "@/lib/og";
import { seo, softwareApplicationJsonLd, websiteJsonLd } from "@/lib/seo";
import { highlightExamples, Home } from "@/pages/home";

export const Route = createFileRoute("/_site/")({
	loader: () => highlightExamples(),
	// The examples are fixed at build time.
	staleTime: Infinity,
	staticData: {
		og: {
			title: "Version history",
			titleAccent: "you can run.",
			description: siteConfig.description,
			badges: [{ label: "Overview", tone: "amber" }],
			footerLabel: siteConfig.name,
			footerTone: "output",
			visual: "home",
		},
	},
	head: ({ match }) => {
		const imagePath = ogImageUrl(match.fullPath);

		return seo({
			title: siteConfig.name,
			description: siteConfig.description,
			path: match.fullPath,
			image: {
				path: imagePath,
				alt: `${siteConfig.name}: Version history you can run.`,
			},
			markdownPath: "/index.md",
			jsonLd: [
				websiteJsonLd({ image: imagePath }),
				softwareApplicationJsonLd(
					docsPackages.map(({ folder, name, description }) => ({
						folder,
						name,
						description,
						published: latestSnapshot(folder) !== undefined,
					})),
				),
			],
		});
	},
	component: Page,
});

function Page() {
	const examples = Route.useLoaderData();

	return <Home examples={examples} />;
}
