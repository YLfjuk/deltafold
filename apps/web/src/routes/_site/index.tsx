import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { siteOgImage } from "@/lib/og";
import { seo, websiteJsonLd } from "@/lib/seo";
import { highlightExamples, Home } from "@/pages/home";

export const Route = createFileRoute("/_site/")({
	loader: () => highlightExamples(),
	// The examples are fixed at build time.
	staleTime: Infinity,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: siteConfig.name,
			description: siteConfig.description,
			path: Route.to,
			image: {
				path: siteOgImage.home,
				alt: `${siteConfig.name}: Version history you can run.`,
			},
			jsonLd: websiteJsonLd({ image: siteOgImage.home }),
		}),
	component: Page,
});

function Page() {
	const examples = Route.useLoaderData();

	return <Home examples={examples} />;
}
