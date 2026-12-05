import { describe, expect, it } from "vite-plus/test";

import { markdown } from "@/pages/home/__fixtures__/changelog";
import { versions } from "@/pages/home/__fixtures__/release";
import { route, steps } from "@/pages/home/__fixtures__/upgrade";
import { changelogMarkdown, examples } from "@/pages/home/examples";

// The snippet modules run the code the homepage shows. These tests check that the results
// match what the shown comments print.

const shown = (id: string) => {
	const example = examples.find((candidate) => candidate.id === id);

	if (example === undefined) throw new Error(`No example "${id}".`);

	return example;
};

/** A printed array, one element per comment line, in the style of the shown comments. */
const printedList = (items: ReadonlyArray<string>) =>
	["// [", ...items.map((item) => `//   ${item},`), "// ]"].join("\n");

describe("homepage examples", () => {
	it("resolves the upgrade plan through the shortcut", () => {
		expect(route).toBe("1.0.0>[1-to-2]>2.0.0");
		expect(steps).toEqual([
			'In app.json, rename "retries" to "maxRetries"',
			'In app.json, rename "timeout" to "requestTimeout"',
		]);

		const { code } = shown("upgrade").output;
		expect(code).toContain(`// ${JSON.stringify(route)}`);
		expect(code).toContain(printedList(steps.map((step) => `'${step}'`)));
	});

	it("plans the release of a pending change", () => {
		expect(versions).toEqual([
			["@acme/widgets", "2.0.0", "changes"],
			["@acme/adapter", "2.0.0", "alignment"],
		]);

		expect(shown("release").output.code).toContain(
			printedList(
				versions.map((row) => `[${row.map((cell) => JSON.stringify(cell)).join(", ")}]`),
			),
		);
	});

	it("renders the changelog", () => {
		expect(markdown.trim()).toBe(changelogMarkdown);
		expect(shown("changelog").output.code).toBe(markdown.trim());
	});
});
