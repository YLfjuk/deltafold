import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo, websiteJsonLd } from "@/lib/seo";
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
	head: (): ReturnType<typeof seo> => {
		const imagePath = ogImageUrl(Route.to);

		return seo({
			title: siteConfig.name,
			description: siteConfig.description,
			path: Route.to,
			image: {
				path: imagePath,
				alt: `${siteConfig.name}: Version history you can run.`,
			},
			jsonLd: websiteJsonLd({ image: imagePath }),
		});
	},
	component: Page,
});

function Page() {
	const examples = Route.useLoaderData();

	return <Home examples={examples} />;
}
