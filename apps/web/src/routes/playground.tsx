import { createFileRoute } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import { pageMeta, siteConfig } from "@/configs/site";
import { baseOptions } from "@/layouts/base";
import { siteOgImage } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Playground } from "@/pages/playground";

export const Route = createFileRoute("/playground")({
	// The playground runs entirely in the browser.
	ssr: false,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `${pageMeta.playground.title} | ${siteConfig.name}`,
			description: pageMeta.playground.description,
			path: Route.to,
			image: {
				path: siteOgImage.playground,
				alt: `${pageMeta.playground.title} | ${siteConfig.name}`,
			},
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
