import { createFileRoute } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import { siteConfig } from "@/configs/site";
import { baseOptions } from "@/layouts/base";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Playground } from "@/pages/playground";

const description = "Run a scripted upgrade in a browser terminal and review the changes it makes.";

export const Route = createFileRoute("/playground")({
	// The playground runs entirely in the browser.
	ssr: false,
	staticData: {
		og: {
			title: "Playground",
			description,
			badges: [{ label: "Playground", tone: "orange" }],
			footerLabel: "Browser workbench",
			footerTone: "upper",
			visual: "playground",
		},
	},
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Playground | ${siteConfig.name}`,
			description,
			path: Route.to,
			image: { path: ogImageUrl(Route.to), alt: `Playground | ${siteConfig.name}` },
		}),
	component: PlaygroundRoute,
});

function PlaygroundRoute() {
	return (
		<HomeLayout {...baseOptions()}>
			<Playground />
		</HomeLayout>
	);
}
