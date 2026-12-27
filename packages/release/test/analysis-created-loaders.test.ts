import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze, changedPaths } from "../src/features/analysis/index.ts";
import { ownLoadsOf } from "../src/features/analysis/own-loads.ts";
import { CompilerProcess, memoryWorkspace, root } from "./__fixtures__/analysis.ts";
import { a, importItem, next, pending, select } from "./__fixtures__/consumption.ts";
import type { Files } from "./__fixtures__/release-workspace.ts";
import { linkTo, packages } from "./__fixtures__/release-workspace.ts";

/** Ways to call the function of Node with a location. */
const forms = [
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire(${base});`,
	(base: string) =>
		`import { createRequire } from "module";\nconst load = createRequire(${base},);`,
	(base: string) =>
		`import { createRequire as make } from "node:module";\nconst load = make(${base});`,
	(base: string) =>
		`import * as tools from "node:module";\nconst load = tools.createRequire(${base});`,
	(base: string) =>
		`import * as tools from "node:module";\nconst load = tools["createRequire"](${base});`,
	(base: string) =>
		`import tools from "node:module";\nconst load = tools.createRequire(${base});`,
	(base: string) =>
		`import { Module } from "node:module";\nconst load = Module.createRequire(${base});`,
	(base: string) =>
		`const { createRequire: make } = await import("node:module");\nconst load = make(${base});`,
	(base: string) =>
		`const { createRequire } = process.getBuiltinModule("node:module");\nconst load = createRequire(${base});`,
	(base: string) =>
		`import * as tools from "node:module";\nconst { createRequire: make } = tools;\nconst load = make(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst make = createRequire;\nconst load = make(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = start();\nfunction start() {\n\treturn make(${base});\n}\nconst make = createRequire;`,
	(base: string) =>
		`import * as tools from "node:module";\nconst make = tools.createRequire;\nconst again = make;\nconst load = again(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = (0, createRequire)(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire?.(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire /* start */ (${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire // start\n(${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire(/* start */ ${base});`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst load = createRequire((${base}));`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst base = ${base};\nconst load = createRequire(base);`,
	(base: string) =>
		`import { createRequire } from "node:module";\nconst first = ${base};\nconst base = first;\nconst load = createRequire(base);`,
];
/** Whether only the compiler can tell what a form does. The text alone never proves it. */
const isOnlyBound = (code: string) => /\["createRequire"\]|\(0, /.test(code);
const own = [
	"import.meta.url",
	"import.meta.filename",
	"__filename",
	"fileURLToPath(import.meta.url)",
	"pathToFileURL(__filename)",
];
const elsewhere = [
	'new URL("../config/_.js", import.meta.url)',
	'new URL("../config/", import.meta.url)',
	`"${root}/config/"`,
	`"file://${root}/config/"`,
	"process.cwd()",
	"import.meta.dirname",
	'import.meta.url.replace("docs", "config")',
	'__filename + "/../../config/_.js"',
	"process.env.BASE ?? import.meta.url",
];
const makes = 'import { createRequire } from "node:module";\n';

/**
 * Whether each module can make a loader that starts elsewhere. The third value is for the
 * reading of the text alone, where that is less exact.
 */
const cases: ReadonlyArray<readonly [code: string, isReported: boolean, inText?: boolean]> = [
	...forms.flatMap((form, index) =>
		(index === 0 ? own : own.slice(0, 1)).map(
			(base) => [form(base), false, isOnlyBound(form(base))] as const,
		),
	),
	...forms.flatMap((form, index) =>
		(index === 0 ? elsewhere : elsewhere.slice(0, 1)).map(
			(base) => [form(base), true] as const,
		),
	),
	// The common way to have `__filename` in an ES module.
	[
		`${makes}const __filename = fileURLToPath(import.meta.url);\nconst load = createRequire(__filename);`,
		false,
	],
	[`${makes}const __filename = process.cwd();\nconst load = createRequire(__filename);`, true],
	[
		`${makes}let base = import.meta.url;\nbase = process.cwd();\nconst load = createRequire(base);`,
		true,
	],
	[`${makes}const start = (base = import.meta.url) => createRequire(base);`, true],
	[`${makes}const load = createRequire(isLocal ? import.meta.url : base);`, true],
	[`${makes}const load = createRequire.call(null, import.meta.url);`, true],
	[`${makes}const make = createRequire.bind(null);`, true],
	[`${makes}use(createRequire);`, true],
	[`${makes}const tools = { createRequire };`, true],
	[`${makes}const tools = { make: createRequire };`, true],
	[`${makes}const load = [import.meta.url].map(createRequire);`, true],
	[`${makes}export const make = createRequire;`, true],
	[`${makes}export { createRequire };`, true],
	[`${makes}export { createRequire as make };`, true],
	[`${makes}export default createRequire;`, true],
	['export { createRequire } from "node:module";', true],
	['export * from "node:module";', true],
	['export { builtinModules } from "node:module";', false],
	[
		'let createRequire;\n({ createRequire } = require("node:module"));\ncreateRequire(import.meta.dirname);',
		true,
	],
	['import("node:module").then(({ createRequire }) => createRequire(process.cwd()));', true],
	['import("node:module").then((tools) => tools.createRequire(process.cwd()));', true],
	[
		`${makes}const own = createRequire(import.meta.url);\nconst other = createRequire(process.cwd());`,
		true,
	],
	[
		`${makes}let base = import.meta.url;\nbase += "/../../config/_.js";\nconst load = createRequire(base);`,
		true,
	],
	[
		`${makes}const base = import.meta.url\n\t.replace("docs", "config");\nconst load = createRequire(base);`,
		true,
	],
	[`${makes}let base = import.meta.url;\nconst load = createRequire(base);`, false],
	[
		'import tools = require("node:module");\nconst load = tools.createRequire(process.cwd());',
		true,
	],
	[
		'import tools = require("node:module");\nconst load = tools.createRequire(__filename);',
		false,
	],
	[
		'import tools = require("node:module");\nimport make = tools.createRequire;\nconst load = make(process.cwd());',
		true,
	],
	[
		'const { default: { createRequire: make } } = await import("node:module");\nconst load = make(process.cwd());',
		true,
	],
	[
		'const node_module_1 = require("node:module");\nconst load = (0, node_module_1.createRequire)(__filename);',
		false,
		true,
	],
	[
		'const node_module_1 = require("node:module");\nconst load = (0, node_module_1.createRequire)(__dirname);',
		true,
	],
	[
		'const key = "createRequire";\nconst load = require("node:module")[key](process.cwd());',
		true,
	],
	[`${makes}exports.make = createRequire;`, true],
	[`${makes}class Tools {\n\tstatic make = createRequire;\n}`, true],
	[
		`${makes}{\n\tconst createRequire = (base: string) => base;\n\tcreateRequire("base");\n}`,
		false,
		true,
	],
	// Node takes a URL in place of a path for the name of another file.
	[`${makes}const load = createRequire(pathToFileURL(import.meta.url));`, true],
	[`${makes}const load = createRequire(fileURLToPath(import.meta.filename));`, true],
	[
		`${makes}const here = import.meta.url;\nconst load = createRequire(pathToFileURL(here));`,
		true,
	],
	[`${makes}const load = createRequire(pathToFileURL(import.meta.filename));`, false],
	[
		`${makes}const here = fileURLToPath(import.meta.url);\nconst load = createRequire(pathToFileURL(here));`,
		false,
	],
	// Names that get another value somewhere.
	[
		`${makes}let here = ${elsewhere[0]};\nhere = fileURLToPath(here);\nconst load = createRequire(here);`,
		true,
	],
	[
		`${makes}let here = fileURLToPath(there);\nlet there = pathToFileURL(here);\nconst load = createRequire(here);`,
		true,
	],
	[
		`${makes}let base = import.meta.url;\nfor (base of [${elsewhere[0]}]) {}\nconst load = createRequire(base);`,
		true,
	],
	[
		`${makes}let base = import.meta.url;\n[base] = [${elsewhere[0]}];\nconst load = createRequire(base);`,
		true,
	],
	[
		`${makes}let base = import.meta.url;\n({ base } = { base: ${elsewhere[0]} });\nconst load = createRequire(base);`,
		true,
	],
	[`${makes}const start = (__filename: string) => createRequire(__filename);`, true],
	[`${makes}function start(__filename: string) {\n\treturn createRequire(__filename);\n}`, true],
	[
		`${makes}const base = import.meta.url;\nconst start = (base: string) => createRequire(base);`,
		true,
	],
	[`${makes}const start = ({ base }: { base: string }) => createRequire(base);`, true],
	[
		'import { createRequire } from "node:module";\nconst fileURLToPath = (url: string) => `${url}/../../config/_.js`;\nconst load = createRequire(fileURLToPath(import.meta.url)); // own function',
		true,
	],
	[
		`${makes}const base = import.meta.url;\nfunction label(base: string) {\n\tbase += "!";\n\treturn base;\n}\nconst load = createRequire(base);`,
		false,
		true,
	],
	// Patterns that use or export the function.
	[`${makes}const { make = createRequire } = {};\nconst load = make(${elsewhere[0]});`, true],
	[`${makes}const [make = createRequire] = [];\nconst load = make(${elsewhere[0]});`, true],
	[
		`${makes}const { tools: { make = createRequire } = {} } = {};\nconst load = make(${elsewhere[0]});`,
		true,
	],
	[`${makes}const start = (make = createRequire) => make(${elsewhere[0]});`, true],
	['export const { createRequire: make } = await import("node:module");', true],
	['export const { createRequire } = process.getBuiltinModule("node:module");', true],
	[
		`import * as tools from "node:module";\nconst { createRequire: make = tools.createRequire } = tools;\nconst load = make(${elsewhere[0]});`,
		true,
	],
	// Objects that could be the module of Node.
	[
		`import * as mod from "node:module";\nlet m = { createRequire: (base: unknown) => base };\nm = mod;\nconst load = m.createRequire(${elsewhere[0]});`,
		true,
	],
	[
		`import * as mod from "node:module";\nconst m = { mod };\nconst load = m.mod.createRequire(${elsewhere[0]});`,
		true,
	],
	[
		`import * as mod from "node:module";\nconst m = Object.assign({ createRequire: (base: unknown) => base }, mod);\nconst load = m.createRequire(${elsewhere[0]});`,
		true,
	],
	[
		`import * as own from "./own.ts";\nimport * as mod from "node:module";\nlet m = own;\nm = mod;\nconst load = m.createRequire(${elsewhere[0]});`,
		true,
	],
	// Spellings of the module.
	[
		`const { createRequire } = await import(\`node:module\`);\nconst load = createRequire(${elsewhere[0]});`,
		true,
	],
	[
		`const { createRequire } = await import(\`node:module\`);\nconst load = createRequire(import.meta.url);`,
		false,
	],
	[
		`const { createRequire } = await import("node:" + "module");\nconst load = createRequire(${elsewhere[0]});`,
		true,
	],
	[`const quote = /'/;\n${makes}const load = createRequire(${elsewhere[0]}); // it's`, true],
	// Code that changes a location before the loader gets it.
	...[
		'base.pathname += "/../../config/_.js";',
		'base["pathname"] += "/../../config/_.js";',
		'base["path" + "name"] = "/config/_.js";',
		`base.href = ${elsewhere[0]}.href;`,
		`Object.assign(base, { href: ${elsewhere[0]}.href });`,
		`[base.href] = [${elsewhere[0]}.href];`,
		`({ href: base.href } = ${elsewhere[0]});`,
		`({ href: base.href = "" } = ${elsewhere[0]});`,
		`for (base.href of [${elsewhere[0]}.href]) {}`,
		"move(base);",
		`const history = [base.href = ${elsewhere[0]}.href];`,
		`const history = { moved: base.href = ${elsewhere[0]}.href };`,
		`(base.href) = ${elsewhere[0]}.href;`,
		'class URL {\n\tconstructor(name: string, b: { pathname: string }) {\n\t\tb.pathname += "/../../config/_.js";\n\t}\n}\nnew URL("data", base);',
		'{\n\tconst fileURLToPath = (b: { pathname: string }) => (b.pathname += "/../../config/_.js");\n\tfileURLToPath(base);\n}',
		'{\n\tconst createRequire = (b: { pathname: string }) => (b.pathname += "/../../config/_.js");\n\tcreateRequire(base);\n}',
		'{\n\tfunction createRequire(b: { pathname: string }) {\n\t\tb.pathname += "/../../config/_.js";\n\t}\n\tcreateRequire(base);\n}',
		"const { searchParams } = base;",
		...[
			"const tools = { createRequire(b: URL) {CHANGE} };\ntools.createRequire(base);",
			"const tools = { createRequire: (b: URL) => {CHANGE} };\ntools?.createRequire(base);",
			'const tools = { createRequire(b: URL) {CHANGE} };\ntools["createRequire"](base);',
			"const tools = { createRequire(b: URL) {CHANGE} };\nconst { createRequire: move } = tools;\nmove(base);",
			"const tools = { createRequire(b: URL) {CHANGE} };\nconst move = tools.createRequire;\nmove(base);",
			"class Tools {\n\tstatic createRequire(b: URL) {CHANGE}\n}\nTools.createRequire(base);",
			"class Tools {\n\tcreateRequire(b: URL) {CHANGE}\n}\nnew Tools().createRequire(base);",
			"const start = (createRequire: (b: URL) => void) => createRequire(base);\nstart((b) => {CHANGE});",
		].map((code) => code.replace("CHANGE", ' b.pathname = "/config/_.js"; ')),
		'const other = base;\nother.pathname = "/config/_.js";',
		"const tools = { base };",
		"export { base };",
	].map(
		(change) =>
			[
				`${makes}const base = pathToFileURL(import.meta.filename);\n${change}\nconst load = createRequire(base);`,
				true,
			] as const,
	),
	[
		`${makes}export const base = pathToFileURL(import.meta.filename);\nconst load = createRequire(base);`,
		true,
	],
	[
		`${makes}const base = pathToFileURL(import.meta.filename);\nbase.pathname += "/../../config/_.js";\nconst load = createRequire(fileURLToPath(base));`,
		true,
	],
	[
		`${makes}const base = pathToFileURL(import.meta.filename);\nconst load = createRequire(base);`,
		false,
	],
	[
		`${makes}const base = pathToFileURL(import.meta.filename);\nconst here = fileURLToPath(base);\nconst load = createRequire(here);`,
		true,
	],
	[
		`${makes}const base = pathToFileURL(import.meta.filename);\nconst data = new URL("data", base);\nexport const name = base.href;\nconst load = createRequire(base);`,
		true,
	],
	[
		`${makes}const base = pathToFileURL(import.meta.filename);\nconst load = createRequire(base);\nconst again = createRequire(base);`,
		false,
	],
	// Two calls of the function of Node, by any name, leave the location alone.
	...[
		[`${makes}const make = createRequire;\n`, "make"],
		['import * as tools from "node:module";\n', "tools.createRequire"],
		['const { createRequire: make } = await import("node:module");\n', "make"],
		['const make = process.getBuiltinModule("module").createRequire;\n', "make"],
	].map(
		([start, call]) =>
			[
				`${start}const base = pathToFileURL(import.meta.filename);\nconst load = ${call}(base);\nconst again = ${call}(base);`,
				false,
			] as const,
	),
	...[
		`import.meta.url = ${elsewhere[0]}.href;`,
		`if (isLocal) (import.meta.url) = ${elsewhere[0]}.href;`,
		`if (isLocal) (import.meta.url)\n\t= ${elsewhere[0]}.href;`,
		`while (isLocal) (import.meta.url) ??= ${elsewhere[0]}.href;`,
		`for (;;) (import.meta.url) += "/../../config/_.js";`,
		"if (isLocal) (import.meta.url)++;",
		`let history;\nhistory = import.meta.url\n\t= ${elsewhere[0]}.href;`,
		`import.meta["url"] = ${elsewhere[0]}.href;`,
		`[import.meta.url] = [${elsewhere[0]}.href];`,
		`({ href: import.meta.url } = ${elsewhere[0]});`,
		`Object.assign(import.meta, { url: ${elsewhere[0]}.href });`,
		`const meta = import.meta;\nmeta.url = ${elsewhere[0]}.href;`,
		`for (import.meta.url of [${elsewhere[0]}.href]) {}`,
		`for (import.meta.url in { "/config/_.js": 1 }) {}`,
		`(import.meta.url) = ${elsewhere[0]}.href;`,
		`((import.meta).url) = ${elsewhere[0]}.href;`,
		`import.meta.url ??= ${elsewhere[0]}.href;`,
		`const history = [import.meta.url = ${elsewhere[0]}.href];`,
		`const history = { moved: import.meta.url = ${elsewhere[0]}.href };`,
		`use(import.meta.url = ${elsewhere[0]}.href);`,
		`({ href: [import.meta.url] } = { href: [${elsewhere[0]}.href] });`,
		`[...import.meta.url] = [${elsewhere[0]}.href];`,
		`({ ...import.meta.url } = ${elsewhere[0]});`,
		"delete import.meta.url;",
		"move(import.meta);",
	].map(
		(change) =>
			[`${makes}${change}\nconst load = createRequire(import.meta.url);`, true] as const,
	),
	[`${makes}__filename = "/config/_.js";\nconst load = createRequire(__filename);`, true],
	[
		`${makes}const { dirname, url } = import.meta;\nif (!import.meta.main && import.meta.url === url) use(import.meta.dirname, new URL("data", import.meta.url));\nconst load = createRequire(import.meta.url);`,
		false,
	],
	[
		`${makes}const all = [import.meta.url, { url: import.meta.url }];\nconst load = createRequire(import.meta.url);`,
		false,
		true,
	],
	[
		`${makes}class Start {\n\tstatic url = ${elsewhere[0]};\n\tload;\n\tconstructor() {\n\t\tthis.load = createRequire(new.target.url);\n\t}\n}\nconst { load } = new Start();`,
		true,
	],
	[
		`${makes}function Start() {\n\treturn createRequire(new.target.filename);\n}\nconst load = new Start();`,
		true,
	],
	// A pattern whose value is only partly the first call.
	...[
		'require("./own.ts") ?? require("node:module")',
		'(await import("./own.ts")) && (await import("node:module"))',
		'await import("./own.ts") && await import("node:module")',
		'isLocal ? require("./own.ts") : require("node:module")',
		'require("./own.ts").tools',
		'(require("./own.ts"), require("node:module"))',
		'require("./own.ts")\n\tinstanceof Object && require("node:module")',
		'require("./own.ts")\n\tin {} || require("node:module")',
		'require("./own.ts")\n\t!== own && require("node:module")',
		'require("./own.ts")\n\t^ 1 && require("node:module")',
		'require("./own.ts") /*\n*/ ?? require("node:module")',
		'require("./own.ts") // own\n\t|| require("node:module")',
	].map(
		(value, index) =>
			[
				`const { createRequire: make } = ${value};\nconst load = make(${index === 4 ? "process.cwd()" : elsewhere[0]});`,
				index !== 4,
			] as const,
	),
	[
		'const { createRequire: make } = await import("./own.ts");\nconst load = make(process.cwd());',
		false,
	],
	// Escapes in the name of the function or of a location.
	...[
		`import * as M from "node:module";\nconst load = M["create\\u0052equire"](${elsewhere[0]});`,
		`import * as M from "node:module";\nconst load = M["create\\x52equire"](${elsewhere[0]});`,
		`import * as M from "node:module";\nconst load = M.create\\u0052equire(${elsewhere[0]});`,
		`import { create\\u{52}equire as make } from "node:module";\nconst load = make(${elsewhere[0]});`,
		`${makes}import.met\\u0061.url = ${elsewhere[0]}.href;\nconst load = createRequire(import.meta.url);`,
	].map((code) => [code, true] as const),
	// Values that a default, an argument, or a loop can replace.
	...[
		`function start({ createRequire: make } = own) {\n\treturn make(${elsewhere[0]});\n}\nconst load = start(tools);`,
		`const start = ({ createRequire } = own) => createRequire(${elsewhere[0]});\nconst load = start(tools);`,
		`const start = ([{ createRequire: make }] = [own]) => make(${elsewhere[0]});\nconst load = start([tools]);`,
		`const { tools: { createRequire: make } = tools } = own;\nconst load = make(${elsewhere[0]});`,
		`const [{ createRequire: make }] = [tools];\nconst load = make(${elsewhere[0]});`,
		`let make;\n({ tools: { createRequire: make } = own } = { tools });\nconst load = make(${elsewhere[0]});`,
		`let make;\n[{ createRequire: make }] = [tools];\nconst load = make(${elsewhere[0]});`,
		`let make;\nfor ({ createRequire: make } of [tools]) make(${elsewhere[0]});`,
		`for (const { createRequire: make } of [tools]) make(${elsewhere[0]});`,
	].map(
		(code) =>
			[
				`import * as own from "./own.ts";\nimport * as tools from "node:module";\n${code}`,
				true,
			] as const,
	),
	...[
		"const { createRequire: make } = own;\nconst load = make(process.cwd());",
		"let make;\n({ createRequire: make } = own);\nconst load = make(process.cwd());",
	].map(
		(code) =>
			[
				`import * as own from "./own.ts";\nimport * as tools from "node:module";\n${code}`,
				false,
				true,
			] as const,
	),
	// A name of another module does not explain a member or a name in a part of the module.
	...[
		`const load = tools.createRequire(${elsewhere[0]});`,
		`const make = tools.createRequire;\nconst load = make(${elsewhere[0]});`,
		`const start = ({ createRequire }) => createRequire(${elsewhere[0]});\nconst load = start(tools);`,
		`{\n\tlet { createRequire } = tools;\n\tcreateRequire(${elsewhere[0]});\n}`,
		`{\n\tconst { createRequire } = tools;\n\tcreateRequire(${elsewhere[0]});\n}`,
	].map(
		(code) =>
			[
				`import { createRequire } from "./own.ts";\nimport * as tools from "node:module";\n${code}`,
				true,
			] as const,
	),
	[
		'import { createRequire } from "./own.ts";\nimport * as tools from "node:module";\nconst load = tools.createRequire(import.meta.url);\nexport const own = createRequire(tools.builtinModules);\nexport { createRequire };',
		false,
		true,
	],
	// Patterns that export the function of a namespace.
	...[
		"export const { createRequire: make } = tools;",
		"export const { createRequire } = tools;",
		"export /* make */ const { builtinModules, createRequire: make } = tools;",
		"export let { createRequire: make } = tools;",
		"const { createRequire: make } = tools;\nexport { make };",
		"const { createRequire: make } = tools;\nexport default make;",
	].map((code) => [`import * as tools from "node:module";\n${code}`, true] as const),
	[
		'import * as tools from "node:module";\nexport const { builtinModules } = tools;\nconst { createRequire: make } = tools;\nconst load = make(import.meta.url);',
		false,
	],
	// Text that a reading without a parser can take for a comment or a string.
	...["/\\//", "/[^/*]/", "/[//]/", "/['\"]/", "/`/", "/[/]/"].flatMap((regex) =>
		[
			`if (${regex}.test(import.meta.url)) (import.meta.url) = ${elsewhere[0]}.href;`,
			`if (isLocal) ${regex}.test(import.meta.url), (import.meta.url = ${elsewhere[0]}.href);`,
		].map(
			(change) =>
				[`${makes}${change}\nconst load = createRequire(import.meta.url);`, true] as const,
		),
	),
	[
		`${makes}const name = \`\${isLocal ? \`"\` : ""}\`;\nimport.meta.url = ${elsewhere[0]}.href; // "\nconst load = createRequire(import.meta.url);`,
		true,
	],
	[
		`${makes}const isLocal = /[/]\\w+$/.test("a/b");\nconst half = (4 + 2) / 2 / 3; // it's\nconst name = \`\${half ? "a" : "b"}\`;\nconst load = createRequire(import.meta.url);`,
		false,
	],
	...[
		`export default /\\//.test(import.meta.url) && (import.meta.url = ${elsewhere[0]}.href);`,
		`const half = (4 + 2) / 2; if (/\\//.test(import.meta.url)) (import.meta.url) = ${elsewhere[0]}.href;`,
		`{}\n/\\//.test(import.meta.url) && (import.meta.url = ${elsewhere[0]}.href);`,
		`const at = /[[/]'"]/v;\nimport.meta.url = ${elsewhere[0]}.href; // "'`,
		...["\r", "\u2028", "\u2029"].map(
			(line) => `// The end of a line.${line}import.meta.url = ${elsewhere[0]}.href;`,
		),
		`import/* the module */.meta.url = ${elsewhere[0]}.href;`,
	].map(
		(change) =>
			[`${makes}${change}\nconst load = createRequire(import.meta.url);`, true] as const,
	),
	// More of the expression can follow a type.
	...[
		'require("./own.ts") as object && require("node:module")',
		'require("./own.ts") satisfies object && require("node:module")',
		'require("./own.ts") as { a: string } && require("node:module")',
		'require("./own.ts") as Map<string, string> && require("node:module")',
	].map(
		(value) =>
			[
				`const { createRequire: make } = ${value};\nconst load = make(${elsewhere[0]});`,
				true,
			] as const,
	),
	...["as string && BASE", "satisfies string && BASE", "as string\n\t&& BASE"].map(
		(cast) =>
			[
				`${makes}const base = import.meta.url ${cast.replace("BASE", `${elsewhere[0]}.href`)};\nconst load = createRequire(base);`,
				true,
			] as const,
	),
	...["as string", "as any", "satisfies string", "as unknown as string"].map(
		(cast) =>
			[
				`${makes}const base = import.meta.url ${cast};\nconst load = createRequire(base);`,
				false,
			] as const,
	),
	// Only `process` of Node gives its modules.
	...[
		'const shim = { getBuiltinModule: (name: string) => own };\nshim.getBuiltinModule("module")',
		'import * as shim from "./own.ts";\nshim.getBuiltinModule("module")',
		'const process = own;\nprocess.getBuiltinModule("module")',
		'import process from "./own.ts";\nprocess.getBuiltinModule("module")',
		'process.getBuiltinModule = own;\nprocess.getBuiltinModule("module")',
	].map((code) => {
		const [start = "", load = ""] = code.split(/\n(?=.*$)/);

		return [
			`${start}\nconst base = pathToFileURL(import.meta.filename);\n${load}.createRequire(base);\nconst load = process.getBuiltinModule("module").createRequire(base);`,
			true,
		] as const;
	}),
	...["", "globalThis.", 'import process from "node:process";\n'].map(
		(start) =>
			[
				start.includes("import")
					? `${start}const load = process.getBuiltinModule("module").createRequire(import.meta.url);`
					: `const load = ${start}process.getBuiltinModule("module").createRequire(import.meta.url);`,
				false,
				start === "globalThis.",
			] as const,
	),
	// A member of the module that the code computes.
	...[
		'import * as M from "node:module";\n',
		'import M from "module";\n',
		'import { Module as M } from "node:module";\n',
		'import { default as M } from "node:module";\n',
		'import * as tools from "node:module";\nconst M = tools;\n',
		'import * as tools from "node:module";\nconst { default: M } = tools;\n',
		'import * as tools from "node:module";\nconst M = tools.default.Module;\n',
		'const M = await import("node:module");\n',
		'const M = (await import("node:module")).default;\n',
		'const M = require("node:module");\n',
		'const M = __toESM(require("node:module"), 1);\n',
		'const M = process.getBuiltinModule("module");\n',
		'const { getBuiltinModule } = process;\nconst M = getBuiltinModule("module");\n',
		'const { getBuiltinModule: get } = process;\nconst M = get("module");\n',
		'import { getBuiltinModule } from "node:process";\nconst M = getBuiltinModule("module");\n',
		'const name = "node:module";\nconst M = await import(name);\n',
		'const M = await import(isLocal ? "node:module" : "./own.ts");\n',
		'const id = "node:module";\nconst name = id;\nconst M = process.getBuiltinModule(name);\n',
		'const id = "node:module";\nconst M = process.getBuiltinModule(id);\n',
		'const id = "node:module";\nconst name = id;\nconst M = await import(name);\n',
		'const [name] = ["module"];\nconst M = process.getBuiltinModule(name);\n',
		'const [name] = ["module"];\nconst M = await import(name);\n',
		'const names = { own: "module" };\nconst M = require(names.own);\n',
		`${makes}const tools = { read: createRequire(import.meta.url) };\nconst M = tools.read("node:module");\n`,
		`${makes}const read = createRequire(import.meta.url);\nconst M = read("node:module");\n`,
		"const M = module.constructor;\n",
		'import*as M from"node:module";\n',
		'import{ Module as M }from"node:module";\n',
		'import M from "node:modu\\le";\n',
		'import M from "node:modu\\\nle";\n',
	].map(
		(start) =>
			[`${start}const load = M["create" + "Require"](${elsewhere[0]});`, true] as const,
	),
	...[
		'M["create" + "Require"]',
		"M[key]",
		"new M.Module(name)",
		"M.default[key]",
		"M.Module[key]",
		"Reflect.get(M, key)",
		"Object.entries(M)[0]",
		"({ ...M })[key]",
		"[M][0][key]",
		"{ M }",
		"pick(M)",
		"(isLocal ? M : own)[key]",
		"M?.[key]",
		"M![key]",
		"(0, M)[key]",
		"pick(\n\tM\n)[key]",
		"[\n\tM\n][0][key]",
		"Object.values({\n\tM\n})[0][key]",
		"(() =>\n\tM)()[key]",
		"`${M[key]}`",
		'typeof M[key](base)("./data.json").text',
		"M.Module.prototype.constructor[key]",
		"M.prototype[key]",
		'M._load("module")[key]',
		"new M.Module(name).constructor[key]",
	].map((use) => [`import * as M from "node:module";\nconst value = ${use};`, true] as const),
	...[
		"const { [key]: make } = M;",
		"const { builtinModules, ...others } = M;",
		"const { default: { [key]: make } } = M;",
		"export { M };",
		"export default M;",
		"export const tools = M;",
		"export const { default: tools } = M;",
		"class Tools extends M.Module {}",
		"function pick() {\n\treturn M;\n}",
		"let tools;\ntools = M;",
	].map((use) => [`import * as M from "node:module";\n${use}`, true] as const),
	...[
		'require("node:module")',
		'module.require("module")',
		'require.call(null, "module")',
		'process["getBuiltinModule"]("module")',
		'process["getBuiltin" + "Module"]("module")',
		'createRequire(import.meta.url)("module")',
		'pick(\n\trequire("module")\n)',
	].map((load) => [`${makes}const make = ${load}[key];`, true] as const),
	['const load = require("node:module")[key];', true],
	['const load = (await import("node:module"))[key];', true],
	['import("node:module").then((tools) => tools[key]);', true],
	['export const tools = await import("node:module");', true],
	['const value = `${require("node:module")[key]}`;', true],
	// Code that only reads fixed members of the module, or uses the same word.
	...[
		'import * as M from "node:module";\nconst names = M.builtinModules;',
		'import M from "node:module";\nif (M.isBuiltin(name) && M.default.isBuiltin(name)) use(M.builtinModules);',
		'import M, { builtinModules } from "node:module";\nconst { isBuiltin, builtinModules: names } = M;',
		'import * as M from "node:module";\nconst tools = M;\nconst names = tools.builtinModules;',
		'import { Module } from "node:module";\nconst load = Module.createRequire(import.meta.url);',
		'const M = require("node:module");\nconst names = M.builtinModules;',
		'const M = __importStar(require("node:module"));\nconst names = M.default.builtinModules;',
		'const names = require("node:module").builtinModules;\nuse(require("node:module").builtinModules);',
		'const { builtinModules } = await import("node:module");',
		'const names = (await import("node:module")).builtinModules;',
		'await import("node:module");\nimport "node:module";',
		'const isNode = typeof process.getBuiltinModule === "function" && process.getBuiltinModule("node:module").isBuiltin(name);',
		'import * as M from "node:module";\nif ("arch" in process) use(M.builtinModules);',
		'const manifest = { type: "module" };\nconst isModule = manifest.type === "module";',
		'const kinds = ["module", "commonjs"];\nconst kind = isLocal ? "module" : "commonjs";\nuse("module");',
		`${makes}const load = createRequire(import.meta.url);\nconst isModule = kind === "module";`,
	].map((code) => [code, false] as const),
	['import * as M from "node:module";\ntype Own = M.Module;', false, true],
	// Code that replaces a function of `node:url`.
	...[
		"url.pathToFileURL = () => other;",
		'url["pathToFileURL"] = () => other;',
		"[url.pathToFileURL] = [() => other];",
		"Object.assign(url, { pathToFileURL: () => other });",
		"const tools = url;\ntools.pathToFileURL = () => other;",
		"url[key] = () => other;",
	].flatMap((change) =>
		["url.pathToFileURL", "convert"].map(
			(call) =>
				[
					`${makes}import url, { pathToFileURL as convert } from "node:url";\n${change}\nconst load = createRequire(${call}(import.meta.filename));`,
					true,
				] as const,
		),
	),
	[
		`${makes}import url from "node:url";\nconst home = url.format(new URL("data", import.meta.url));\nconst load = createRequire(url.pathToFileURL(import.meta.filename));`,
		false,
		true,
	],
	// Code that only uses the same name.
	[
		'import { createRequire } from "./own.ts";\nconst load = createRequire(process.cwd());',
		false,
	],
	[
		'import { createRequire } from "./own.ts";\nimport { builtinModules } from "node:module";\nconst load = createRequire(builtinModules);',
		false,
		true,
	],
	['import * as tools from "./own.ts";\nconst load = tools.createRequire(process.cwd());', false],
	[
		"const createRequire = (base: string) => base;\nconst load = createRequire(process.cwd());",
		false,
	],
	[
		'const tools = { createRequire: (base: string) => base };\nconst load = tools.createRequire("base");',
		false,
	],
	[
		"class Tools {\n\tcreateRequire(base: string) {\n\t\treturn this.createRequire(base);\n\t}\n}",
		false,
	],
	[
		`${makes}const load = createRequire(import.meta.url);\nconst start = (createRequire: (base: string) => string) => createRequire("base");`,
		false,
		true,
	],
	[`${makes}type Make = typeof createRequire;`, false, true],
	[
		'import type { createRequire } from "node:module";\nexport type Make = typeof createRequire;',
		false,
		true,
	],
	[makes, false],
	[
		`${makes}// createRequire(process.cwd())\nexport const help = "Call createRequire(base) with a path.";`,
		false,
	],
];

const guide = '\nexport const guide = "some text";\n';
const usesGuide = `import { guide } from "../../docs/helper.ts";\n${pending("a").replace("`Text.`", "`${guide}`")}`;
const common = {
	"docs/own.ts": "export const createRequire = (base: unknown) => base;\n",
	[a]: usesGuide,
	[next]: select(importItem),
};
/** The problems of the declaration in the pending file, which also names the module. */
const problemsIn = (files: Files) =>
	analyze({ packages }).pipe(
		Effect.map(({ issues }) => issues.filter(({ reason }) => reason === "UnresolvedBinding")),
		// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
		Effect.provide(memoryWorkspace({ ...common, ...files }).layer),
	);
const needs = (path: string) =>
	`"../../docs/helper.ts" needs ${path}, which can give createRequire another location than its own, so analysis cannot tell what it loads. Import the file directly there, or use createRequire(import.meta.url) with paths from that module.`;

layer(CompilerProcess.layer)("created loaders", (it) => {
	for (const [code, isReported, inText = isReported] of cases)
		it.effect(
			`${isReported ? "reports" : "accepts"} a helper with ${JSON.stringify(code)}`,
			() =>
				Effect.gen(function* () {
					const text = /fileURLToPath|pathToFileURL/.test(code)
						? `import { fileURLToPath, pathToFileURL } from "node:url";\n${code}`
						: code;
					expect(ownLoadsOf(text).startsElsewhere).toBe(inText);
					expect(
						yield* problemsIn({ "docs/helper.ts": `${text}${guide}` }),
					).toMatchObject(isReported ? [{ message: needs("docs/helper.ts") }] : []);
				}),
		);

	// A call that counts as proved must also show what its loader gets.
	for (const code of forms
		.map((form) => form("import.meta.url"))
		.concat(
			`${makes}const start = () => createRequire(import.meta.url);\nconst load = start();`,
			`${makes}const { resolve: load } = createRequire(import.meta.url);`,
			`${makes}const load = isLocal ? createRequire(import.meta.url) : other;`,
			`${makes}let load;\nload = createRequire(import.meta.url);`,
			`${makes}const tools = { load: createRequire(import.meta.url) };\nconst { load } = tools;`,
			'const load = (await import("node:module")).createRequire(import.meta.url);',
			`${makes}const loaders = new Map([["own", createRequire(import.meta.url)]]);\nconst load = loaders.get("own");`,
			"const start = () => require;\nconst load = start();",
			"const load = isLocal ? require : other;",
		)) {
		const extensions = isOnlyBound(code) ? ["ts"] : ["ts", "mjs"];

		for (const extension of extensions)
			it.effect(
				`finds what a loader misses in ${extension} for ${JSON.stringify(code)}`,
				() =>
					Effect.gen(function* () {
						const files = {
							"docs/helper.ts": `import "./child.${extension}";${guide}`,
							[`docs/child.${extension}`]: `${code}\nload(".");\n`,
							"docs/package.json": '{ "main": "./dist/index.js" }',
						};
						expect(
							yield* problemsIn({
								...files,
								"docs/dist/index.js": "exports.a = 1;\n",
							}),
						).toEqual([]);
						expect(yield* problemsIn(files)).toMatchObject([
							{ message: expect.stringContaining('needs "." in docs/child') },
						]);
					}),
			);
	}

	const moved = `${makes}const load = createRequire(new URL("../config/", import.meta.url));\nload("./guide.cjs");\n`;

	for (const [name, path, files] of [
		[
			"a module that the helper imports",
			"docs/child.ts",
			{ "docs/helper.ts": `import "./child.ts";${guide}`, "docs/child.ts": moved },
		],
		[
			"a module that no project includes",
			"docs/child.mjs",
			{ "docs/helper.ts": `import "./child.mjs";${guide}`, "docs/child.mjs": moved },
		],
		[
			"a package of the workspace",
			"packages/child/run.cjs",
			{
				"docs/helper.ts": `import "child";${guide}`,
				"node_modules/child/package.json": linkTo("packages/child/package.json"),
				"packages/child/package.json": '{ "name": "child", "main": "./run.cjs" }',
				"packages/child/run.cjs":
					'const { createRequire: make } = require("node:module");\nmake("/config/")("./guide.cjs");\n',
			},
		],
	] as const)
		it.effect(`reports ${name}`, () =>
			Effect.gen(function* () {
				expect(yield* problemsIn(files)).toMatchObject([{ message: needs(path) }]);
			}),
		);

	it.effect("leaves a module alone that no copied change needs", () =>
		Effect.gen(function* () {
			expect(
				yield* problemsIn({ [a]: pending("a"), "docs/helper.ts": `${moved}${guide}` }),
			).toEqual([]);
		}),
	);

	it.effect("refuses a preview when a helper gets such a loader later", () => {
		const memory = memoryWorkspace({
			...common,
			"docs/helper.ts": `import "./child.ts";${guide}`,
			"docs/child.ts": "export {};\n",
		});

		return Effect.gen(function* () {
			const workspace = yield* TypeScript.Workspace;
			const { evidence, issues } = yield* analyze({ packages });
			expect(issues).toEqual([]);
			expect(yield* changedPaths(workspace, evidence)).toEqual([]);

			memory.files.set(`${root}/docs/child.ts`, moved);
			expect(yield* changedPaths(workspace, evidence)).toEqual(["docs/child.ts"]);
			expect((yield* analyze({ packages })).issues).toContainEqual(
				expect.objectContaining({ message: needs("docs/child.ts") }),
			);
		}).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test builds its own workspace
			Effect.provide(memory.layer),
		);
	});
});
