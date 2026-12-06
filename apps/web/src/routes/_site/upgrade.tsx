import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { parseSelection, selectionInput } from "@/features/upgrade-guide";
import { ogImageUrl } from "@/lib/og";
import { seo } from "@/lib/seo";
import { Upgrade } from "@/pages/upgrade";

const description =
	"Pick two versions of a package and read the upgrade guide its history resolves.";

export const Route = createFileRoute("/_site/upgrade")({
	// Any value passes, so a shared link with a bad value still opens the calculator.
	validateSearch: selectionInput,
	staticData: {
		og: {
			title: "Upgrade calculator",
			description,
			badges: [{ label: "Upgrade guide", tone: "indigo" }],
			footerLabel: "Version planner",
			footerTone: "lower",
			visual: "upgrade",
		},
	},
	head: (): ReturnType<typeof seo> =>
		seo({
			title: `Upgrade calculator | ${siteConfig.name}`,
			description,
			path: Route.to,
			image: {
				path: ogImageUrl(Route.to),
				alt: `Upgrade calculator | ${siteConfig.name}`,
			},
		}),
	component: Page,
});

function Page() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<Upgrade
			description={description}
			parsed={parseSelection(search)}
			onChange={(selection) => navigate({ search: selection, replace: true })}
		/>
	);
}
