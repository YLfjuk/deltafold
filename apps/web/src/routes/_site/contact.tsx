import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Contact } from "@/pages/contact";

const title = "Contact";
const description = "Where to ask questions and report bugs or security issues.";

export const Route = createFileRoute("/_site/contact")({
	staticData: {
		og: {
			title,
			description,
			badges: [{ label: "Contact", tone: "indigo" }],
			footerLabel: "Support",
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
	return <Contact description={description} />;
}
