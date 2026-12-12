import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { compile } from "@mdx-js/mdx";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { pages, read } from "../src/index.ts";
import * as TypeDoc from "../src/typedoc.ts";

const fixture = fileURLToPath(new URL("__fixtures__/widgets", import.meta.url));
const aliased = fileURLToPath(new URL("__fixtures__/aliased", import.meta.url));
const solution = fileURLToPath(new URL("__fixtures__/solution", import.meta.url));
const starred = fileURLToPath(new URL("__fixtures__/starred", import.meta.url));
const referenced = fileURLToPath(new URL("__fixtures__/referenced", import.meta.url));

const render = (dir: string) =>
	Effect.gen(function* () {
		return yield* pages(yield* read(dir));
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each fixture is rendered once
		Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, TypeDoc.layer)),
		Effect.runPromise,
	);

let files: ReadonlyMap<string, string> = new Map();

beforeAll(async () => {
	// A relative directory resolves against the working directory.
	const rendered = await render(relative(process.cwd(), fixture));
	files = new Map(rendered.map((page) => [page.path, page.contents]));
});

const count = (text: string, part: string) => text.split(part).length - 1;

/** The import block at the top of a page. */
const importsOf = (contents: string | undefined) =>
	/```ts\n((?:.+\n)+?)```/.exec(contents ?? "")?.[1];

const renderedPages = async (dir: string) =>
	new Map((await render(dir)).map((file) => [file.path, file.contents]));

const page = (path: string) => {
	const contents = files.get(path);

	if (contents === undefined) throw new Error(`No page at ${path}`);

	return contents;
};

const mdxPages = () => [...files].filter(([path]) => path.endsWith(".mdx"));

const frontmatterOf = (contents: string) => {
	const match = /^---\n((?:.*\n)*?)---\n/.exec(contents);

	if (match === null) throw new Error("No frontmatter");

	const fields = Object.fromEntries(
		(match[1] ?? "")
			.trimEnd()
			.split("\n")
			.map((line) => {
				const field = /^(\w+): (".*")$/.exec(line);

				if (field === null) throw new Error(`Unexpected frontmatter line: ${line}`);

				return [field[1], JSON.parse(field[2] ?? "")];
			}),
	);

	return { fields, body: contents.slice(match[0].length) };
};

describe("pages", () => {
	it("writes one page per entry point, titled by its import specifier", () => {
		expect(
			Object.fromEntries(
				mdxPages().map(([path, contents]) => [path, frontmatterOf(contents).fields]),
			),
		).toStrictEqual({
			"index.mdx": {
				title: "@acme/widgets",
				description: "Widgets for testing the API reference.",
			},
			"changelog.mdx": {
				title: "@acme/widgets/changelog",
				description: "Text formatting for widget changelogs.",
			},
			"colors.mdx": {
				title: "@acme/widgets/colors",
				description: "API reference for @acme/widgets/colors.",
			},
			"values.mdx": {
				title: "@acme/widgets/values",
				description: "API reference for @acme/widgets/values.",
			},
		});
		expect(importsOf(page("index.mdx"))).toBe(
			'import { Gadget, Widget, WidgetError } from "@acme/widgets";\nimport type { Shapes, Color } from "@acme/widgets";\n',
		);
	});

	it("names exports by public namespace, not by source file", () => {
		expect(
			mdxPages().flatMap(([, contents]) => contents.match(/^#+ .*$/gm) ?? []),
		).toStrictEqual([
			"## Gadget",
			"### Gadget.spin",
			"## Shapes",
			"### Shapes.Circle",
			"## Widget",
			"### Widget.Widget",
			"### Widget.make",
			"## WidgetError",
			"## Color",
			"## format",
			"## Color",
			"## Color",
		]);
	});

	it("shows the declaration that consumers see", () => {
		expect(page("index.mdx")).toContain(
			"const make: <A = never>(id: string, options: {\n    readonly value: A;\n}) => Widget<A>;",
		);
		expect(page("index.mdx")).toContain('readonly _tag: "@acme/widgets/WidgetError";');
		expect(page("index.mdx")).toContain("class WidgetError extends WidgetError_base {");
	});

	it("shows a type and a value that share a name once each", () => {
		expect(count(page("index.mdx"), "type Widget<A = never> = {")).toBe(1);
		expect(count(page("index.mdx"), "const Widget: {")).toBe(1);
	});

	it("shows a type exported with `export type` once, resolved from its value", () => {
		expect(page("index.mdx")).toContain(
			'## Color\n\n```ts\ntype Color = "red" | "green";\n```\n\nA color name.\n\n**Since** `1.3.0`\n',
		);
		expect(page("index.mdx")).not.toContain("The color names");
	});

	it("keeps that type in another entry point that exports it", () => {
		expect(page("colors.mdx")).toContain(
			'import type { Color } from "@acme/widgets/colors";\n```\n\n## Color\n\n```ts\ntype Color = "red" | "green";\n```\n\nA color name.',
		);
	});

	it("keeps the value in another entry point that exports it as a value", () => {
		const values = page("values.mdx");

		expect(values).toContain('import { Color } from "@acme/widgets/values";');
		expect(values).toContain("const Color: {");
		expect(values).toContain("The color names, as a value beside the type.");
		expect(values).toContain('type Color = "red" | "green";');
	});

	it("shows a module comment once, as the page description", () => {
		expect(count(page("changelog.mdx"), "Text formatting for widget changelogs.")).toBe(1);
	});

	it("shows declarations inside a TypeScript namespace", () => {
		expect(page("index.mdx")).toContain(
			"### Shapes.Circle\n\n```ts\ntype Circle = {\n    readonly radius: number;\n};\n```",
		);
	});

	it("writes a page for each export of a shared source file", async () => {
		const rendered = await render(aliased);

		expect(rendered.map((file) => file.path)).toStrictEqual([
			"meta.json",
			"index.mdx",
			"also.mdx",
		]);

		for (const file of rendered.slice(1)) {
			expect(file.contents).toContain("const greet: (name: string) => string;");
		}
	});

	it("finds entry points in the projects a solution tsconfig references", async () => {
		const rendered = new Map(
			(await render(solution)).map((file) => [file.path, file.contents]),
		);

		expect(rendered.get("index.mdx")).toContain("const add: (a: number, b: number) => number;");
		expect(rendered.get("extra.mdx")).toContain("const double: (n: number) => number;");
	});

	it("imports a name that `export *` or `export type *` makes type-only as a type", async () => {
		const rendered = await renderedPages(starred);

		expect(
			Object.fromEntries(
				["index.mdx", "types.mdx", "cycle.mdx", "loop.mdx"].map((path) => [
					path,
					importsOf(rendered.get(path)),
				]),
			),
		).toStrictEqual({
			"index.mdx":
				'import { paint } from "@acme/starred";\nimport type { Color } from "@acme/starred";\n',
			"types.mdx":
				'import { paint } from "@acme/starred/types";\nimport type { Color, brush } from "@acme/starred/types";\n',
			"cycle.mdx": 'import type { Color } from "@acme/starred/cycle";\n',
			"loop.mdx": 'import type { Color } from "@acme/starred/loop";\n',
		});

		for (const path of ["index.mdx", "types.mdx", "cycle.mdx", "loop.mdx"]) {
			expect(rendered.get(path)).toContain('type Color = "red" | "green";');
			expect(rendered.get(path)).not.toContain("const Color");
		}

		expect(rendered.get("types.mdx")).toContain("const brush: (size: number) => number;");

		const values = rendered.get("values.mdx");

		expect(importsOf(values)).toBe('import { Color } from "@acme/starred/values";\n');
		expect(values).toContain("const Color: {");
		expect(values).toContain('type Color = "red" | "green";');
	});

	it("imports a type-only export of another entry point's value as a type", async () => {
		const rendered = await renderedPages(referenced);
		const types = rendered.get("types.mdx");

		expect(importsOf(rendered.get("index.mdx"))).toBe(
			'import { Color } from "@acme/referenced";\n',
		);
		expect(importsOf(types)).toBe(
			'import type { Color, Cool, paint, Warm } from "@acme/referenced/types";\n',
		);
		expect(types).toContain('type Color = "red" | "green";');
		expect(types).not.toContain("const Color");
		expect(types).toContain("const paint: (color: string) => string;");
	});

	it("keeps each type-only alias of the same type", async () => {
		const rendered = await renderedPages(referenced);

		expect(importsOf(rendered.get("tones.mdx"))).toBe(
			'import type { Cool, Warm } from "@acme/referenced/tones";\n',
		);

		for (const path of ["types.mdx", "tones.mdx"]) {
			for (const alias of ["Cool", "Warm"]) {
				expect(rendered.get(path)).toContain(
					`## ${alias}\n\n\`\`\`ts\ntype Color = "red" | "green";\n\`\`\``,
				);
			}
		}
	});

	it("keeps @since versions, including @next on a re-exported namespace", () => {
		expect(page("index.mdx")).toContain(
			"## Gadget\n\nGadgets, re-exported through this file.\n\n**Since** `@next`",
		);
		expect(page("index.mdx")).toContain(
			"Raised when a widget is missing.\n\n**Since** `1.1.0`",
		);
		expect(
			mdxPages().flatMap(([path, contents]) =>
				/\*\*Next\*\*|\*\*Since\*\* ``/.test(contents) ? path : [],
			),
		).toStrictEqual([]);
	});

	it("renders @example blocks as code without checking them", () => {
		expect(page("index.mdx")).toContain(
			'**Example**\n\n```ts\nconst widget = Widget.make("a", { value: 1 });\n```',
		);
	});

	it("escapes prose and keeps inline code", () => {
		expect(page("changelog.mdx")).toContain(
			String.raw`Formats a ` +
				"`Record<string, number>`" +
				String.raw` as text, such as \{a: 1\} or \<b\>.`,
		);
	});

	it("writes MDX that compiles", async () => {
		const failures: Array<string> = [];

		for (const [path, contents] of mdxPages()) {
			await compile(frontmatterOf(contents).body).catch((error: unknown) =>
				failures.push(`${path}: ${String(error)}`),
			);
		}

		expect(failures).toStrictEqual([]);
	});

	it("writes LF line endings and no machine-local paths", () => {
		const local = [fixture, fixture.replaceAll("\\", "/")].map((path) => path.toLowerCase());
		const absolute = /\b[A-Za-z]:[\\/]|file:\/\/|\/(?:Users|home)\/|node_modules|import\("/;
		const failures = [...files].flatMap(([path, contents]) =>
			[
				contents.includes("\r") ? "CR" : [],
				contents.endsWith("\n") ? [] : "no final LF",
				absolute.test(contents) ? "absolute path" : [],
				local.some((prefix) => contents.toLowerCase().includes(prefix))
					? "fixture path"
					: [],
			]
				.flat()
				.map((problem) => `${path}: ${problem}`),
		);

		expect(failures).toStrictEqual([]);
	});
});
