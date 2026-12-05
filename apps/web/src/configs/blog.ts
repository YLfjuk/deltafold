import { siteConfig } from "./site";

export const blogConfig = {
	title: `${siteConfig.name} blog`,
	description: `Releases, design notes, and how ${siteConfig.name} works.`,
} as const;
