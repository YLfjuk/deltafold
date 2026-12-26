import { describe, expect, it } from "@effect/vitest";

import { originsOf } from "../src/features/analysis/loader-origins.ts";

const from = "tools/load.ts";
const header = 'import { createRequire } from "node:module";\n';

describe("originsOf", () => {
	const proven: ReadonlyArray<readonly [text: string, paths: ReadonlyArray<string>]> = [
		["const load = require;", []],
		["createRequire(import.meta.url)", []],
		["createRequire( __filename, )", []],
		['createRequire(new URL("../package.json", import.meta.url))', ["package.json"]],
		['createRequire(new URL("../lib/", import.meta.url))', ["lib/index.js"]],
		['createRequire(new URL("..", import.meta.url))', ["index.js"]],
		['module.createRequire(new URL("./a.js", import.meta.url))', ["tools/a.js"]],
	];

	it.each(proven)("proves the origin of %s", (text, paths) => {
		expect(originsOf(from, header + text)).toEqual({
			paths: [from, ...paths],
			isUnbounded: false,
		});
	});

	const unclear = [
		"createRequire(root)",
		"createRequire(process.cwd() + '/')",
		'createRequire(new URL("../a%20b/", import.meta.url))',
		'createRequire(new URL("../package.json", base))',
		"createRequire(first(second(third())))",
		"const make = createRequire;",
		'import { createRequire as make } from "node:module";',
		'export { createRequire } from "node:module";',
		'module["createRequire"](import.meta.url)',
	];

	it.each(unclear)("does not prove the origin of %s", (text) => {
		expect(originsOf(from, text)).toMatchObject({ isUnbounded: true });
	});
});
