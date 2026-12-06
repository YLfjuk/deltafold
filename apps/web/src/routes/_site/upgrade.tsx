import { createFileRoute } from "@tanstack/react-router";

import { pageMeta, siteConfig } from "@/configs/site";
import { parseSelection, selectionInput } from "@/features/upgrade-guide";
import { siteOgImage } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Upgrade } from "@/pages/upgrade";

export const Route = createFileRoute("/_site/upgrade")({
	// Any value passes, so a shared link with a bad value still opens the calculator.
	validateSearch: selectionInput,
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `${pageMeta.upgrade.title} | ${siteConfig.name}`,
			description: pageMeta.upgrade.description,
			path: Route.to,
			image: {
				path: siteOgImage.upgrade,
				alt: `${pageMeta.upgrade.title} | ${siteConfig.name}`,
			},
		}),
	component: Page,
});

function Page() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<Upgrade
			description={pageMeta.upgrade.description}
			parsed={parseSelection(search)}
			onChange={(selection) => navigate({ search: selection, replace: true })}
		/>
	);
}
