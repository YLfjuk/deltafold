import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { About } from "@/pages/about";

const description = `What ${siteConfig.name} is, its packages, and its license.`;

export const Route = createFileRoute("/_site/about")({
	head: (): ReturnType<typeof seo> =>
		seo({ title: `About | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

function Page() {
	return <About description={description} />;
}
