import { blogConfig } from "@/configs/blog";
import { formatDate } from "@/core/date";
import type { OgCardData } from "@/lib/og";

export type BlogPostOgSummary = {
	readonly url: string;
	readonly title: string;
	readonly description: string;
	readonly date: string;
	readonly author: string;
};

export function blogPostOgCard(post: BlogPostOgSummary): OgCardData {
	return {
		title: post.title,
		description: post.description,
		badges: [{ label: "Blog", tone: "orange" }],
		eyebrow: { primary: formatDate(post.date), secondary: `By ${post.author}` },
		footerPath: post.url,
		footerLabel: blogConfig.title,
		footerTone: "upper",
	};
}
