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
	])("finds what a module gives its own loader: %j", (text) => {
		expect([...ownLoadsOf(text)]).toEqual(["./child"]);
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
		expect([...ownLoadsOf(text)]).toEqual([]);
	});
});
