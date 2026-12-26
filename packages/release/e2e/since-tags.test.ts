import { describe, expect, it } from "@effect/vitest";
import type { Node, SourceFile } from "typescript/ast";
import {
	isJsxText,
	isNoSubstitutionTemplateLiteral,
	isRegularExpressionLiteral,
	isStringLiteral,
	isTemplateHead,
	isTemplateMiddle,
	isTemplateTail,
} from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";

import { stampSince } from "../src/features/workspace/since-tags.ts";

const tag = "/** @since @next */";

/** Statements where a slash, `<`, quote, or brace has more than one possible reading. */
const statements = [
	"a = b / 2;",
	"a = b / c / d;",
	"a = b./* c */default / 2;",
	"a = b // (\n/ 2;",
	'type A = string\n/"/.test(b);',
	"if (a) /`/.test(b);",
	"a = b++ / 2;",
	'a = /[/"]/;',
	"a = /[</>]/;",
	"a = /[</p>]/;",
	"a = b < c;",
	"a = f<string>(b);",
	"a = `${b / 2}/`;",
	'a = "docs/";',
	"a = { b: 1 } / 2;",
	"{ a; }\n/'/.test(b);",
];

const literals = [
	`a = "docs/ ${tag}";`,
	`a = "\\\n${tag}";`,
	`a = \`\n${tag}\n\`;`,
	`a = \`\${b}${tag}\${"'"}\`;`,
	`a = /[${tag}]/;`,
	`a = b / 2 / "/ ${tag}".length;`,
];

const elements = [
	`a = <>${tag}</>;`,
	`a = <p>\n${tag}\n</p>;`,
	`a = < // b\n p>${tag}</p>;`,
	`a = <UI . Code>${tag}</UI./* b */Code>;`,
	`a = <p title="C:\\" id="${tag}" />;`,
	`a = <p id="\n${tag}">it's</p>;`,
	`a = <p>{/* </p> */ b}"${tag}"</p>;`,
	`a = <p /* > */ b // />\r\n>${tag}</p>;`,
	`a = <Box<string>>{\`\`}${tag}</Box>;`,
];

/** Elements by token. Space and comments can stand between any two of them. */
const tokens = [
	["a = ", "<", "p", ">", tag, "<", "br", "/", ">", "</", "p", ">", ";"],
	["a = ", "<", ">", tag, "</", ">", ";"],
	["a = ", "<", "UI", ".Code", "b", "=", '"/"', ">", tag, "</", "UI", ".Code", ">", ";"],
	["a = ", "<", "Box", "<", "string", ">", ">", "{", "b", "}", tag, "</", "Box", ">", ";"],
	["a = ", "<", "p", "b", "=", "{", "c", "/", "2", "}", ">", tag, "</", "p", ">", ";"],
	["a = ", "<", "x", ":", "y", "{", "...", "b", "}", ">", tag, "</", "x", ":", "y", ">", ";"],
];
const gaps = [" ", "\n", " /* c */ ", " // c\n", " // c\r\n"];
/** A name and an attribute need a space between them anyway. */
const join = (part: string, next = "") => (/\w$/.test(part) && /^\w/.test(next) ? " " : "");
const spacedElements = tokens.flatMap((parts) =>
	parts.flatMap((_, index) =>
		gaps.map((gap) => {
			return parts
				.map((part, at) => part + (at === index ? gap : join(part, parts[at + 1])))
				.join("");
		}),
	),
);

const programs = [
	["ts", literals],
	["tsx", [...literals, ...elements]],
] as const;
const combined = programs.flatMap(([extension, texts]) =>
	statements.flatMap((first) =>
		statements.flatMap((second) =>
			texts.map((text) => ({
				extension,
				source: `${first}\n${second}\n${text}\n${tag}\nexport const z = 1;\n`,
			})),
		),
	),
);

const sources = [
	...combined,
	...["", 'type A = string\n/"/.test(b);\n', "a = b / 2;\n"].flatMap((first) =>
		spacedElements.map((element) => ({
			extension: "tsx",
			source: `${first}${element}\n${tag}\nexport const z = 1;\n`,
		})),
	),
];

/** Where the parser finds text that only looks like a tag. */
const literalRanges = (file: SourceFile) => {
	const found: Array<{ readonly start: number; readonly end: number }> = [];
	const visit = (node: Node): void => {
		if (isJsxText(node)) found.push({ start: node.pos, end: node.end });
		else if (
			isStringLiteral(node) ||
			isRegularExpressionLiteral(node) ||
			isNoSubstitutionTemplateLiteral(node) ||
			isTemplateHead(node) ||
			isTemplateMiddle(node) ||
			isTemplateTail(node)
		)
			found.push({ start: node.getStart(file), end: node.end });
		else node.forEachChild(visit);
	};
	visit(file);

	return found;
};

describe("Replace.since beside the TypeScript parser", () => {
	it("edits only comments, and stamps the ordinary tag", () => {
		const root = "/since-tags";
		const configPath = `${root}/tsconfig.json`;
		const files = sources.map(({ extension }, index) => `${root}/${index}.${extension}`);
		const config = { compilerOptions: { noLib: true, types: [], jsx: "preserve" }, files };
		using api = new API({ cwd: root });
		using snapshot = api.createSnapshot({
			fileSystem: createFileSystemLayer([
				[configPath, JSON.stringify(config)],
				...sources.map(({ source }, index) => [files[index] ?? "", source] as const),
			]),
			openProjects: [configPath],
		});
		const program = snapshot.getConfiguredProject(configPath)?.program;

		if (program === undefined) throw new Error("Missing compiler project");

		expect(program.getSyntacticDiagnostics()).toEqual([]);
		const wrong: Array<string> = [];

		for (const [index, { source }] of sources.entries()) {
			const path = files[index] ?? "";
			const file = program.getSourceFile(path);

			if (file === undefined) throw new Error(`Missing ${path}`);

			const literal = literalRanges(file);
			let expected = "";
			let end = 0;

			for (const { index: at } of source.matchAll(/@next/g)) {
				const isLiteral = literal.some((range) => range.start <= at && at < range.end);
				expected += source.slice(end, at) + (isLiteral ? "@next" : "2.0.0");
				end = at + "@next".length;
			}

			expected += source.slice(end);

			if (stampSince(path, source, "2.0.0").text !== expected) wrong.push(source);
		}

		expect(wrong).toEqual([]);
	}, 60_000);
});
