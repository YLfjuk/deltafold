import { remark } from "remark";
import { describe, expect, it } from "vite-plus/test";

import { dropMarkdownTitles, remarkDropTitle } from "@/lib/docs/remark-drop-title";

const included = "# deltafold\n\n## 0.2.2\n\n- Keep a package's name.\n";

const run = async (data: Record<string, unknown>) =>
	String(await remark().use(remarkDropTitle).process({ value: included, data }));

describe("remarkDropTitle", () => {
	it("drops the included title when the page sets its own", async () => {
		const output = await run({ frontmatter: { title: "Changelog" } });

		expect(output).not.toContain("# deltafold");
		expect(output).toContain("## 0.2.2");
	});

	it("keeps the title of a page without a frontmatter title", async () => {
		expect(await run({ frontmatter: {} })).toContain("# deltafold");
		expect(await run({})).toContain("# deltafold");
	});

	it("drops the title of a file that <include> inlined as a nested root", () => {
		const tree = {
			type: "root",
			children: [
				{
					type: "root",
					children: [
						{ type: "heading", depth: 1 },
						{ type: "heading", depth: 2 },
					],
				},
			],
		};

		remarkDropTitle()(tree, { data: { frontmatter: { title: "Changelog" } } });

		expect(tree.children[0]?.children).toEqual([{ type: "heading", depth: 2 }]);
	});
});

describe("dropMarkdownTitles", () => {
	it("drops level-one headings outside code fences", () => {
		const markdown = ["# deltafold", "", "## 0.2.2", "", "```sh", "# a comment", "```"];

		expect(dropMarkdownTitles(markdown.join("\n"))).toBe(markdown.slice(1).join("\n"));
	});
});
