import { describe, expect, it } from "vite-plus/test";

import { renderRss } from "@/lib/blog/rss";

describe("renderRss", () => {
	it("renders escaped items with RFC 822 dates", () => {
		const xml = renderRss({
			title: "deltafold blog",
			description: "Notes & releases",
			url: "https://deltafold.dev/blog",
			feedUrl: "https://deltafold.dev/blog/rss.xml",
			items: [
				{
					title: "Plans <and> guides",
					description: "What's new",
					url: "https://deltafold.dev/blog/intro",
					date: "2026-11-28",
					author: "YLfjuk",
				},
			],
		});

		expect(xml).toContain("<description>Notes &amp; releases</description>");
		expect(xml).toContain("<title>Plans &lt;and&gt; guides</title>");
		expect(xml).toContain("<description>What&apos;s new</description>");
		expect(xml).toContain("<pubDate>Sat, 28 Nov 2026 00:00:00 GMT</pubDate>");
		expect(xml).toContain("<lastBuildDate>Sat, 28 Nov 2026 00:00:00 GMT</lastBuildDate>");
		expect(xml).toContain(
			'<atom:link href="https://deltafold.dev/blog/rss.xml" rel="self" type="application/rss+xml"/>',
		);
	});

	it("leaves out the build date when there are no items", () => {
		const xml = renderRss({
			title: "deltafold blog",
			description: "Notes",
			url: "https://deltafold.dev/blog",
			feedUrl: "https://deltafold.dev/blog/rss.xml",
			items: [],
		});

		expect(xml).not.toContain("<lastBuildDate>");
		expect(xml).not.toContain("<item>");
	});
});
