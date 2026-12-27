import { describe, expect, it } from "vite-plus/test";

import { literalsOf } from "../src/features/analysis/mentions.ts";

describe("literalsOf", () => {
	it.each([
		['import a from "./a.ts";', "static"],
		['import("./a.ts");', "static"],
		['export * from "./a.ts";', "static"],
		['require("./a.ts");', "static"],
		['require.resolve("./a.ts");', "static"],
		['require(/* first */ "./a.ts");', "static"],
		['import // first\n  "./a.ts";', "static"],
		['import a from // first\r\n// second\n"./a.ts";', "static"],
		['export * from // first\n"./a.ts";', "static"],
		['require( // first\n"./a.ts");', "static"],
		['load( // first\n"./a.ts");', "call"],
		['load /* first */ ("./a.ts");', "call"],
		['load // first\n("./a.ts");', "call"],
		['import // first (one)\n"./a.ts";', "static"],
		[`import // ${"long ".repeat(200)}\n"./a.ts";`, "static"],
		[`import /* ${"long ".repeat(200)} */ "./a.ts";`, "static"],
		[`import(${"/* a */ // b (c)\n".repeat(40)}"./a.ts" /* d */);`, "static"],
		['require("./a.ts" /* first */ + name);', "call"],
		['const path = ("./a.ts");', "other"],
		['const important = "./a.ts";', "other"],
		['module.require("./a.ts");', "call"],
		['const load = require; require("./a.ts");', "call"],
		['from("./a.ts");', "call"],
		['load?.("./a.ts");', "call"],
		['load<string>("./a.ts");', "call"],
		['const path = "./a.ts";', "other"],
		['text.split(".");', "other"],
	])("reads %s as %s", (text, position) => {
		expect(literalsOf(text)).toMatchObject([{ position, isErased: false }]);
	});

	it.each([
		['load(root + "/" + "tools/a.cjs");', "${}/tools/a.cjs"],
		['load(root + path.sep + "tools/a.cjs");', "${}/tools/a.cjs"],
		['load(root + "/tools" + sep + ("a.cjs"));', "${}/tools/a.cjs"],
		['load(root + /* first */ ("/tools" + ("/a.cjs")));', "${}/tools/a.cjs"],
		['load("./" + "tools/a.cjs");', "./tools/a.cjs"],
		['load([root, "tools", "a.cjs"].join("/"));', "${}/tools/a.cjs"],
		['load(join(root, ("tools"), (("a.cjs"))));', "${}/tools/a.cjs"],
	])("joins the strings in %s", (text, path) => {
		expect(literalsOf(text)).toContainEqual({
			text: path,
			position: "other",
			isErased: false,
			isPart: true,
		});
	});

	it.each(['load("./tools/" + name);', 'load(root + "/tools/" + name);', "count++;"])(
		"joins no path in %s, which the code computes to its end",
		(text) => {
			expect(literalsOf(text).filter((literal) => literal.text.includes("${}"))).toEqual([]);
		},
	);

	it.each([
		['require("./\\\na.ts");', false],
		['require("./\\\r\na.ts");', false],
		[String.raw`require("./\x61.ts");`, false],
		['import type { A } from "./\\\na.ts";', true],
	])("reads the specifier in %s without its escape", (text, isErased) => {
		expect(literalsOf(text)).toContainEqual({
			text: "./a.ts",
			position: "static",
			isErased,
			isPart: false,
		});
	});

	it.each([
		['import type { A } from "./a.ts";', true],
		['export type { A } from "./a.ts";', true],
		['import type from "./a.ts";', false],
		['import type A from "./a.ts";', true],
		['import type * as A from "./a.ts";', true],
		['export type * from "./a.ts";', true],
		['import type A = require("./a.ts");', true],
		['import type { A /* first */, B as C } from "./a.ts";', true],
		['import { type A } from "./a.ts";', false],
		['import type$ from "./a.ts";', false],
		['import type\u0394 from "./a.ts";', false],
		['import type\\u0061 from "./a.ts";', false],
		['import type from "./a.ts";', false],
		['import type from from "./a.ts";', true],
		['import type{ A } from "./a.ts";', true],
		['import type { A } // first\nfrom // second\n"./a.ts";', true],
		['import type { /* import */ A } from "./a.ts";', true],
		['/* import { */ import type { A } from "./a.ts";', true],
		['export type State = number\nimport "./a.ts";', false],
		['export type State = number\nexport * from "./a.ts";', false],
		['export type State = number\nrequire("./a.ts");', false],
	])("reads whether %s disappears: %s", (text, isErased) => {
		expect(literalsOf(text)).toMatchObject([{ position: "static", isErased }]);
	});

	it.each([
		['// The path comes from\n"./a.ts";', "other"],
		['load(// The path comes from\n// the root\n"./a.ts");', "call"],
		['/* The path comes from // the root */\n"./a.ts";', "other"],
		['load( // import\n// from\n"./a.ts");', "call"],
		['load( // import\n// require(\n"./a.ts");', "call"],
		['load( // import\r"./a.ts");', "call"],
		['load( /*/ import // */\n"./a.ts");', "call"],
	])("also reads the string after the comment in %s as %s", (text, position) => {
		expect(literalsOf(text).map((literal) => literal.position)).toEqual(["static", position]);
	});

	it.each([
		['load( // text.split(\n"./a.ts");', "call"],
		['const paths = [ // text.split(\n"./a.ts"];', "call"],
		['load( // path.join(\n".");', "call"],
		['import a // import type b\nfrom "./a.ts";', "static"],
		['import { /* import type { */ a } from "./a.ts";', "static"],
		['export { /* b, export type { */ a } from "./a.ts";', "static"],
		['import { /* b */ /* import type {\n*/ a } from "./a.ts";', "static"],
		['import { // import type {\na } from "./a.ts";', "static"],
		['createRequire(url); load( // import type A = require(\n"./a.ts");', "call"],
	])("keeps the string in %s as a whole path that loads", (text, position) => {
		expect(literalsOf(text)).toContainEqual({
			text: text.includes("a.ts") ? "./a.ts" : ".",
			position,
			isErased: false,
			isPart: false,
		});
	});

	it.each([
		"/* import /*",
		"/* require( /*",
		"/* import type A from /*",
		"/* import //",
		"// import /*",
		"/*",
		"/*/",
	])("stops at the end of %s", (text) => {
		expect(literalsOf(text)).toEqual([]);
	});

	it("reads an import after a comment with a quote", () => {
		expect(literalsOf(`import /* first (one), don't */ './a.ts';`)).toContainEqual({
			text: "./a.ts",
			position: "static",
			isErased: false,
			isPart: false,
		});
	});

	it("reads no path in a type import", () => {
		const [code, continued] = ["./my docs/a.ts", "./my docs/\\\na.ts"].map((path) =>
			literalsOf(`import type { A } from "${path}";`),
		);

		expect(code).toMatchObject([{ isErased: true }]);
		expect(continued?.filter(({ text }) => text.endsWith("a.ts"))).toMatchObject([
			{ isErased: true },
		]);
	});

	it.each([
		"import ",
		"require(",
		"import /*",
		"import type A ",
		"import //",
		"import //\n",
		"import //\nfrom /*",
		"// word\n",
		"// import\n",
		"// require\n",
		"/* from */",
		"( // word\n",
		"import type // word\n",
		"import type {",
		"import type A = require",
		"import type * as ",
	])("reads a long text after %s in time", (start) => {
		expect(literalsOf(`${start}${" ".repeat(200_000)}`)).toEqual([]);
		expect(literalsOf(start.repeat(20_000))).toEqual([]);
	});

	it.each([`"'`, `'"\\\\" `, `"a \\"b' `, `" \\\\`, "`\n\"'", "`\n'\\\\\"a=,", "\n\"a='b,"])(
		"reads many quotes such as %s in time",
		(part) => {
			expect(literalsOf(part.repeat(5000)).filter(({ text }) => text === "./a.ts")).toEqual(
				[],
			);
		},
	);

	it.each([
		`print("section ${"=".repeat(4000)}");`,
		`exec("print '${"=".repeat(4000)} hello'");`,
		`exec("print '${"= ".repeat(2000)}'");`,
	])("reads a long line of equals signs in time", (text) => {
		expect(literalsOf(text).filter((literal) => literal.text.includes("/"))).toEqual([]);
	});

	it.each([
		['exec("node ./a.ts");', "./a.ts"],
		['exec("node \\"./a b.ts\\" --run");', "./a b.ts"],
		[`exec("node ./a' b'.ts");`, "./a b.ts"],
		['exec("node ./a\\\\ b.ts");', "./a b.ts"],
		['exec("node\\t./a.ts");', "./a.ts"],
		['exec("true;./a.ts");', "./a.ts"],
		['spawn("node", ["--import=./a.ts"]);', "./a.ts"],
		['spawn("node", ["--env=FILE=./a=b,c.ts"]);', "./a=b,c.ts"],
		['spawn("node", ["--import=./a b.ts"]);', "./a b.ts"],
		['spawn("node", ["--env=FILE=./a b=c.ts"]);', "./a b=c.ts"],
		['spawn("node", ["--files=./a b.ts,./c.ts"]);', "./a b.ts"],
		[`spawn("node", ["--import=./it's a.ts"]);`, "./it's a.ts"],
		[`exec("sh -c 'X=1 node \\"./a b.ts\\"'");`, "./a b.ts"],
	])("reads the path in the command of %s", (code, path) => {
		expect(literalsOf(code)).toContainEqual({
			text: path,
			position: "other",
			isErased: false,
			isPart: true,
		});
	});
});
