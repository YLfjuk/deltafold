import { createFileRoute, Outlet } from "@tanstack/react-router";

import { SiteLayout } from "@/layouts/site";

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
