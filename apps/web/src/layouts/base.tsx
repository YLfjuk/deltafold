import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

import { siteConfig } from "@/configs/site";
import { Logo } from "@/design/logo";
import type { RoutePath, SplatRouteBase } from "@/lib/router";

export function baseOptions(): BaseLayoutProps {
	return {
		nav: {
			title: <Logo label={siteConfig.name} />,
		},
		githubUrl: siteConfig.repositoryUrl,
		themeSwitch: { mode: "light-dark-system" },
		links: [
			{ text: "Docs", url: "/docs" satisfies SplatRouteBase, active: "nested-url" },
			{ text: "Playground", url: "/playground" satisfies RoutePath },
			{ text: "Upgrade", url: "/upgrade" satisfies RoutePath },
			{ text: "Changelog", url: "/changelog" satisfies RoutePath },
			{ text: "Blog", url: "/blog" satisfies RoutePath, active: "nested-url" },
		],
	};
}
