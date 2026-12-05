import { createFileRoute } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import { siteConfig } from "@/configs/site";
import { baseOptions } from "@/layouts/base";
import { seo } from "@/lib/seo";
import { Playground } from "@/pages/playground";

export const Route = createFileRoute("/playground")({
	// The playground runs entirely in the browser.
	ssr: false,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Playground | ${siteConfig.name}`,
			description:
				"Run a scripted upgrade in a browser terminal and review the changes it makes.",
			path: Route.to,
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
