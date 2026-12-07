import { describe, expect, it, vi } from "vite-plus/test";

// Tests run without the varlock plugin, so pin the site origin.
vi.mock("varlock/env", () => ({
	ENV: { VITE_DEPLOY_ENV: "production", VITE_SITE_URL: "https://deltafold.localhost" },
}));
const { blogPostingJsonLd, seo, softwareApplicationJsonLd, websiteJsonLd } =
	await import("@/lib/seo");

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

	it("renders JSON-LD that cannot close its script element", () => {
		const { scripts } = seo({
			title: "Introducing deltafold",
			description: "Ends with </script>",
			path: "/blog/introducing-deltafold",
			jsonLd: blogPostingJsonLd({
				title: "Introducing deltafold",
				description: "Ends with </script>",
				path: "/blog/introducing-deltafold",
				date: "2026-11-28",
				author: "YLfjuk",
			}),
		});

		const [script] = scripts;
		expect(script?.type).toBe("application/ld+json");
		expect(script?.children).not.toContain("</script>");
		expect(JSON.parse(script?.children ?? "")).toMatchObject({
			"@context": "https://schema.org",
			"@type": "BlogPosting",
			url: "https://deltafold.localhost/blog/introducing-deltafold",
			datePublished: "2026-11-28",
			description: "Ends with </script>",
		});
	});

	it("puts several JSON-LD items in one graph, linking npm only for published packages", () => {
		const { scripts } = seo({
			title: "deltafold",
			description: "Plan migrations.",
			path: "/",
			jsonLd: [
				websiteJsonLd(),
				softwareApplicationJsonLd([
					{
						name: "deltafold",
						description: "Core.",
						folder: "deltafold",
						published: true,
					},
					{
						name: "@deltafold/cli",
						description: "CLI.",
						folder: "cli",
						published: false,
					},
				]),
			],
		});

		const graph = JSON.parse(scripts[0]?.children ?? "");

		expect(graph["@context"]).toBe("https://schema.org");
		expect(graph["@graph"].map((item: { "@type": string }) => item["@type"])).toEqual([
			"WebSite",
			"SoftwareApplication",
		]);
		expect(graph["@graph"][1].hasPart).toEqual([
			expect.objectContaining({
				name: "deltafold",
				url: "https://www.npmjs.com/package/deltafold",
			}),
			expect.not.objectContaining({ url: expect.anything() }),
		]);
	});

	it("adds no scripts without JSON-LD", () => {
		expect(
			seo({ title: "deltafold", description: "Plan migrations.", path: "/" }).scripts,
		).toEqual([]);
	});

	it("includes resolved image metadata on website JSON-LD when provided", () => {
		expect(websiteJsonLd({ image: "/og/image.webp" })).toMatchObject({
			"@type": "WebSite",
			url: "https://deltafold.localhost/",
			image: "https://deltafold.localhost/og/image.webp",
		});
		expect(websiteJsonLd()).not.toHaveProperty("image");
	});
});
