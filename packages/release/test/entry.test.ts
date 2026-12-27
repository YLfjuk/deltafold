import { createRequire, registerHooks } from "node:module";

import { expect, it } from "@effect/vitest";

it("loads no compiler from the public entry points", () => {
	const found = new Set<string>();
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			if (!specifier.startsWith(".")) found.add(specifier);

			return next(specifier, {
				...context,
				conditions: [...context.conditions, "@deltafold/dev.src"],
			});
		},
	});

	try {
		const require = createRequire(import.meta.url);

		for (const entry of ["index", "changelog", "npm"]) require(`../src/${entry}.ts`);
	} finally {
		hooks.deregister();
	}

	expect([...found].filter((specifier) => /typescript/.test(specifier))).toEqual([]);
	expect(found).toContain("deltafold");
});
