import { createRequire, registerHooks } from "node:module";

import { expect, it } from "@effect/vitest";
import { Array as Arr, Order } from "effect";

/** The modules outside the package that Node.js loads for one of its entry points. */
const externals = (entry: string) => {
	const found = new Set<string>();
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			const parent = context.parentURL ?? "";

			if (parent.includes("/packages/typescript/src/") && !specifier.startsWith("."))
				found.add(specifier);

			return next(specifier, context);
		},
	});

	try {
		createRequire(import.meta.url)(entry);
	} finally {
		hooks.deregister();
	}

	return Arr.sort(found, Order.String);
};

it("loads only Effect from the neutral entry point", () => {
	expect(externals("../src/index.ts")).toEqual(["effect"]);
});

it("does not load the compiler from the Node.js entry point", () => {
	expect(externals("../src/node.ts")).toEqual([
		"@effect/platform-node-shared/NodeFileSystem",
		"@effect/platform-node-shared/NodePath",
		"effect",
		"node:buffer",
		"node:child_process",
		"node:fs",
		"node:module",
		"node:path",
		"node:url",
	]);
});
