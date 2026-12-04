type Item = {
	readonly title: string;
	readonly description: string;
	/** Absolute. */
	readonly url: string;
	/** An ISO 8601 date such as `2026-11-28`, read as midnight UTC. */
	readonly date: string;
	readonly author: string;
};

type Feed = {
	readonly title: string;
	readonly description: string;
	/** Absolute URL of the page that lists the items. */
	readonly url: string;
	/** Absolute URL of the feed itself. */
	readonly feedUrl: string;
	readonly items: ReadonlyArray<Item>;
};

/** Renders an RSS 2.0 document. */
export function renderRss(feed: Feed): string {
	const { title, description, url, feedUrl, items } = feed;
	const [latest] = items.toSorted((a, b) => b.date.localeCompare(a.date));

	const entries = items.map(
		(item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <guid isPermaLink="true">${escapeXml(item.url)}</guid>
      <description>${escapeXml(item.description)}</description>
      <dc:creator>${escapeXml(item.author)}</dc:creator>
      <pubDate>${toRfc822(item.date)}</pubDate>
    </item>`,
	);

	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(url)}</link>
    <description>${escapeXml(description)}</description>
    <language>en</language>
    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml"/>${
		latest ? `\n    <lastBuildDate>${toRfc822(latest.date)}</lastBuildDate>` : ""
	}
${entries.join("\n")}
  </channel>
</rss>
`;
}

function toRfc822(date: string): string {
	return new Date(`${date}T00:00:00Z`).toUTCString();
}

function escapeXml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}
