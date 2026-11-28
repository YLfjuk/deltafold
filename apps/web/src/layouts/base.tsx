import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

import { siteConfig } from "@/configs/site";
import { Logo } from "@/design/logo";

/** Navigation shared by every layout. */
export function baseOptions(): BaseLayoutProps {
	return {
		nav: {
			title: <Logo label={siteConfig.name} />,
		},
		githubUrl: siteConfig.repositoryUrl,
		themeSwitch: { mode: "light-dark-system" },
		links: [
			{ text: "Docs", url: "/docs", active: "nested-url" },
			{ text: "Playground", url: "/playground" },
			{ text: "Changelog", url: "/changelog" },
			{ text: "Blog", url: "/blog", active: "nested-url" },
		],
	};
}
