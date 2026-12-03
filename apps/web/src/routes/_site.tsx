import { createFileRoute, Outlet } from "@tanstack/react-router";

import { SiteLayout } from "@/layouts/site";

/** Pages with the site navigation and footer. */
export const Route = createFileRoute("/_site")({
	component: SiteRoute,
});

function SiteRoute() {
	return (
		<SiteLayout>
			<Outlet />
		</SiteLayout>
	);
}
