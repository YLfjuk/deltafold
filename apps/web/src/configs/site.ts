import type { Env } from "./env";

export const siteConfig = {
	name: "deltafold",
	description: "Plan migrations along the upgrade paths your package history declares.",
	repositoryUrl: "https://github.com/YLfjuk/deltafold",
} as const;

export const iconByEnv = {
	development: "/icon-development.svg",
	preview: "/icon-preview.svg",
	production: "/icon.svg",
} as const satisfies Record<Env, string>;
