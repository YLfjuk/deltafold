import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

import { siteConfig } from "@/configs/site";
import { Logo } from "@/design/logo";

/** Navigation shared by the home, docs, and playground layouts. */
export function baseOptions(): BaseLayoutProps {
	return {
		nav: {
			title: <Logo label={siteConfig.name} />,
		},
		githubUrl: siteConfig.repositoryUrl,
		links: [{ text: "Playground", url: "/playground" }],
	};
}
