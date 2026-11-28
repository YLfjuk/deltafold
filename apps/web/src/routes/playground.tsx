import { createFileRoute } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import { siteConfig } from "@/configs/site";
import { Playground } from "@/features/playground";
import { baseOptions } from "@/layouts/base";
import { seo } from "@/lib/seo";

export const Route = createFileRoute("/playground")({
	// The playground runs entirely in the browser.
	ssr: false,
	head: () =>
		seo({
			title: `Playground | ${siteConfig.name}`,
			description:
				"Run a scripted upgrade in a browser terminal and review the changes it makes.",
			path: "/playground",
		}),
	component: PlaygroundPage,
});

function PlaygroundPage() {
	return (
		<HomeLayout {...baseOptions()}>
			<Playground />
		</HomeLayout>
	);
}
