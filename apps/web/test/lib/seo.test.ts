import { describe, expect, it } from "@effect/vitest";

import { seo } from "@/lib/seo";

describe("seo", () => {
	it("resolves page, image, and Markdown paths against the site URL", () => {
		const { meta, links } = seo({
			title: "Overview",
			description: "Get started.",
			path: "/docs/packages/deltafold",
			image: { path: "/og/docs/packages/deltafold/image.webp", alt: "Overview" },
			markdownPath: "/llms.mdx/docs/packages/deltafold",
		});

		expect(meta).toContainEqual({
			property: "og:image",
			content: "https://deltafold.localhost/og/docs/packages/deltafold/image.webp",
		});
		expect(meta).toContainEqual({ name: "twitter:card", content: "summary_large_image" });
		expect(links).toEqual([
			{ rel: "canonical", href: "https://deltafold.localhost/docs/packages/deltafold" },
			{
				rel: "alternate",
				type: "text/markdown",
				href: "https://deltafold.localhost/llms.mdx/docs/packages/deltafold",
			},
		]);
	});

	it("leaves out image tags when the page has no image", () => {
		const { meta } = seo({ title: "deltafold", description: "Plan migrations.", path: "/" });

		expect(meta).not.toContainEqual(expect.objectContaining({ property: "og:image" }));
		expect(meta).toContainEqual({ name: "twitter:card", content: "summary" });
	});
});
