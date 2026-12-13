import { Effect, Layer } from "effect";
import { DeclarationReflection, ReflectionKind } from "typedoc";

import type { Entry } from "../../src/packages.ts";
import type { Conversion } from "../../src/typedoc.ts";
import { TypeDoc } from "../../src/typedoc.ts";

/** A conversion whose entry points export nothing. */
export const emptyConversion = (entries: ReadonlyArray<Entry>): Conversion => ({
	modules: entries.map((entry) => ({
		entry,
		reflection: new DeclarationReflection(entry.specifier, ReflectionKind.Module),
		comment: undefined,
	})),
	declarationOf: () => undefined,
	isTypeOnly: () => false,
	warnings: [],
});

/** A TypeDoc service that converts every package to `emptyConversion`. */
export const emptyTypeDoc = Layer.succeed(TypeDoc, {
	convert: (pkg) => Effect.succeed(emptyConversion(pkg.entries)),
});

/** A manifest that exports the given subpaths from `src/<name>.ts`. */
export const manifest = (name: string, subpaths: ReadonlyArray<string> = []) =>
	JSON.stringify({
		name,
		exports: Object.fromEntries(
			subpaths.map((subpath) => [
				subpath,
				{
					"@deltafold/dev.src": `./src/${subpath === "." ? "index" : subpath.slice(2)}.ts`,
				},
			]),
		),
	});
