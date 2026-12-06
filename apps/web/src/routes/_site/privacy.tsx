import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Privacy } from "@/pages/privacy";

const description = "What this site stores in your browser and what happens to requests.";

export const Route = createFileRoute("/_site/privacy")({
	head: (): ReturnType<typeof seo> =>
		seo({ title: `Privacy | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

function Page() {
	return <Privacy description={description} />;
}
