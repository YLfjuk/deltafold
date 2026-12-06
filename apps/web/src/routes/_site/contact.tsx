import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Contact } from "@/pages/contact";

const description = "Where to ask questions and report bugs or security issues.";

export const Route = createFileRoute("/_site/contact")({
	head: (): ReturnType<typeof seo> =>
		seo({ title: `Contact | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

function Page() {
	return <Contact description={description} />;
}
