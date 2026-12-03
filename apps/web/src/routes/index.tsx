import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo, websiteJsonLd } from "@/lib/seo";
import { highlightExamples, Home } from "@/pages/home";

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
