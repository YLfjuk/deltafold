import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { About } from "@/pages/about";

const title = "About";
const description = `What ${siteConfig.name} is, its packages, and its license.`;

export const Route = createFileRoute("/_site/about")({
	staticData: {
		og: {
			title,
			description,
			badges: [{ label: "About", tone: "amber" }],
			footerLabel: "Project",
			footerTone: "upper",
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
	return <About description={description} />;
}
