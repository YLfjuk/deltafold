import { createRouter } from "@tanstack/react-router";

import { SiteLayout } from "@/layouts/site";
import { NotFound } from "@/pages/not-found";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
	return createRouter({
		routeTree,
		defaultPreload: "intent",
		scrollRestoration: true,
		notFoundMode: "root",
		defaultNotFoundComponent: SiteNotFound,
	});
}

function SiteNotFound() {
	return (
		<SiteLayout>
			<NotFound />
		</SiteLayout>
	);
}
