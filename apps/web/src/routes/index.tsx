import { createFileRoute } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { seo } from "@/lib/seo";
import { Home } from "@/pages/home";

export const Route = createFileRoute("/")({
	head: () => seo({ title: siteConfig.name, description: siteConfig.description, path: "/" }),
	component: Home,
});
