import type { Env } from "./env";

export const siteConfig = {
	name: "deltafold",
	description: "Plan migrations along the upgrade paths your package history declares.",
	repositoryUrl: "https://github.com/YLfjuk/deltafold",
} as const;

export const pageMeta = {
	changelog: {
		title: "Changelog",
		description: `Every release of every ${siteConfig.name} package, newest first.`,
	},
	upgrade: {
		title: "Upgrade calculator",
		description:
			"Pick two versions of a package and read the upgrade guide its history resolves.",
	},
	playground: {
		title: "Playground",
		description:
			"Run a scripted upgrade in a browser terminal and review the changes it makes.",
	},
} as const;

export const iconByEnv = {
	development: "/icon-development.svg",
	preview: "/icon-preview.svg",
	production: "/icon.svg",
} as const satisfies Record<Env, string>;
