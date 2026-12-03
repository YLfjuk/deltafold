import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Playground } from "@/pages/playground";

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
	component: Playground,
});
