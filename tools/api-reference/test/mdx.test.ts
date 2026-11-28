import { describe, expect, it } from "vite-plus/test";

import { codeBlock, document, escapeText, frontmatter, inlineCode } from "../src/mdx.ts";

describe("escapeText", () => {
	it("escapes characters that open MDX expressions and JSX", () => {
		expect(escapeText(String.raw`Returns Effect<A> or {} \ a > b`)).toBe(
			String.raw`Returns Effect\<A\> or \{\} \\ a \> b`,
		);
	});
});

describe("codeBlock", () => {
	it("uses a fence longer than any backtick run in the code", () => {
		expect(codeBlock("const a = 1;")).toBe("```ts\nconst a = 1;\n```");
		expect(codeBlock("/** ```ts\nx\n``` */")).toBe("````ts\n/** ```ts\nx\n``` */\n````");
	});
});

describe("inlineCode", () => {
	it("wraps code that contains backticks", () => {
		expect(inlineCode("0.2.2")).toBe("`0.2.2`");
		expect(inlineCode("a`b")).toBe("``a`b``");
		expect(inlineCode("`a")).toBe("`` `a ``");
	});
});

describe("frontmatter", () => {
	it("quotes values that YAML would otherwise read as syntax", () => {
		expect(frontmatter({ title: "@deltafold/release", description: 'a: "b"' })).toBe(
			String.raw`---
title: "@deltafold/release"
description: "a: \"b\""
---`,
		);
	});
});

describe("document", () => {
	it("separates blocks with blank lines and ends with one LF", () => {
		expect(document(["a", "", "b\r\nc"])).toBe("a\n\nb\nc\n");
	});
});
