import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { highlightExamples } from "@/features/landing";
import { seo, websiteJsonLd } from "@/lib/seo";
import { Home } from "@/pages/home";

export const Route = createFileRoute("/")({
	loader: () => highlightExamples(),
	// The examples are fixed at build time.
	staleTime: Infinity,
	head: () =>
		seo({
			title: siteConfig.name,
			description: siteConfig.description,
			path: "/",
			jsonLd: websiteJsonLd(),
		}),
	component: Page,
});

function Page() {
	const examples = Route.useLoaderData();

	return <Home examples={examples} />;
}
