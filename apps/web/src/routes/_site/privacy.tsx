import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Privacy } from "@/pages/privacy";

const title = "Privacy";
const description = "What this site stores in your browser and what happens to requests.";

export const Route = createFileRoute("/_site/privacy")({
	staticData: {
		og: {
			title,
			description,
			badges: [{ label: "Privacy", tone: "indigo" }],
			footerLabel: "Site policy",
			footerTone: "lower",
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
	return <Privacy description={description} />;
}
