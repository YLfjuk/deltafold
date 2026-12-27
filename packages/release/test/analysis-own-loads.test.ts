import { describe, expect, it } from "@effect/vitest";

import { ownLoadsOf } from "../src/features/analysis/own-loads.ts";

describe("ownLoadsOf", () => {
	it.each([
		'const load = require;\nload("./child");',
		'const load = require as NodeJS.Require\nload("./child")',
		'let load: NodeJS.Require;\nload = require;\nload("./child");',
		'const first = require; const second = first; second?.("./child");',
		'const find = require.resolve; find("./child");',
		'const load = createRequire(import.meta.url);\nload("./child");',
		'const require = Module.createRequire(__filename); require("./child");',
		'createRequire(import.meta.url)("./child");',
		'module.require("./child");',
		'const load = (path: string) => require(path);\nload("./child");',
		'function load(path: string) {\n\treturn import(path);\n}\nload("./child");',
		'const target = "./child";\nrequire(target);',
		'const target = "./child" as const;\nrequire.resolve(target);',
		'const target: string = "./child"\nawait import(target)',
		'require(isLocal ? "./child" : "./child");',
		'require("./chi\\\nld");',
		'require("./chi\\\r\nld");',
	])("finds what a module gives its own loader: %j", (text) => {
		expect([...ownLoadsOf(text).names]).toEqual(["./child"]);
	});

	it.each([
		'import { load } from "./load"; load("./child");',
		'import { require } from "./load"; const load = require; load("./child");',
		'const { require } = tools; require("./child");',
		'const load = createRequire(base); load("./child");',
		'const require = createRequire(new URL("../", import.meta.url)); require("./child");',
		'const load = require; join("./child");',
		'const load = require; load("./child/" + name); load(join("./child"));',
		'require.resolve(name, { paths: ["./child"] });',
	])("ignores what another loader or function gets: %j", (text) => {
		expect([...ownLoadsOf(text).names]).toEqual([]);
	});

	it.each([
		['const load = (path) => require(path); load("./child");', false],
		['function load(path) { return require(path); }\nload("./child");', false],
		["require(`./locale/${name}.json`);", false],
		['require("./locale/" + name);', false],
		["require(__dirname);", false],
		['require("./chi\\\nld");', false],
		['const target = isLocal ? "./child" : "./other"; require(target);', true],
		['let target = "./child"; target = find(); require(target);', true],
		['require(paths["child"]);', true],
		['["./child"].map(require);', true],
		['for (const path of ["./child"]) require(path);', true],
		// A reading of the text alone can take the rest of these lines for a comment.
		["if (/\\//.test(path)) require(path);", true],
		["if (/['\"]/.test(path)) require(path);", true],
		['const half = (4 + 2) / 2 / 3; const load = require; load("./child"); // it\'s', false],
		['const target = "./child" as string || path; require(target);', true],
		['require("./child" as string || path);', true],
		['const target = "./child" as string\n\t&& "."; require(target);', true],
		['const target = "./child"\n\t+ path; require(target);', true],
	])("tells whether a loader gets a value that it cannot read: %j", (text, isPartial) => {
		expect(ownLoadsOf(text).isPartial).toBe(isPartial);
	});
});
