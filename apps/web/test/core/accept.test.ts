import { describe, expect, it } from "vite-plus/test";

import { acceptsMarkdown } from "@/core/accept";

describe("acceptsMarkdown", () => {
	it.each([
		"text/markdown",
		"text/html, text/markdown",
		"text/markdown;q=0.5, text/html",
		"text/markdown; charset=utf-8",
		"text/markdown;q=0.01",
		"Text/Markdown",
		"TEXT/MARKDOWN;Q=1",
	])("accepts %s", (accept) => {
		expect(acceptsMarkdown(accept)).toBe(true);
	});

	it.each([
		null,
		"text/html",
		"*/*",
		"text/*",
		"text/html, text/markdown;q=0",
		"text/markdown; q=0.000",
		"text/html, text/markdown;Q=0",
		"text/markdown-extra",
		"application/text/markdown",
	])("rejects %s", (accept) => {
		expect(acceptsMarkdown(accept)).toBe(false);
	});
});
