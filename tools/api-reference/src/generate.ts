import { Data, Effect, FileSystem, Path } from "effect";

import * as PackageConfig from "./configs/package.ts";
import type { Package } from "./packages.ts";
import { discover, slugOf } from "./packages.ts";
import type { Page } from "./render.ts";
import { renderIndex, renderPackage } from "./render.ts";
import { TypeDoc } from "./typedoc.ts";

export type Options = {
	/** The workspace root. */
	readonly root: string;
	/** Where pages are written. Each package's directory in it is replaced. */
	readonly out: string;
	/**
	 * Names of the packages to generate. Without it, every package with public entry
	 * points is generated and `meta.json` at the top of `out` lists them.
	 */
	readonly packages?: ReadonlyArray<string>;
	/** Workspace directories that hold packages, relative to `root`. */
	readonly directories?: ReadonlyArray<string>;
};

export class UnknownPackage extends Data.TaggedError(`${PackageConfig.name}/UnknownPackage`)<{
	readonly package: string;
	readonly known: ReadonlyArray<string>;
}> {}

/** Renders the pages of the given packages without writing them. */
export const pages = (packages: ReadonlyArray<Package>, options: { readonly index: boolean }) =>
	Effect.gen(function* () {
		const typedoc = yield* TypeDoc;
		const result: Array<Page> = options.index ? [renderIndex(packages)] : [];
		for (const pkg of packages) {
			const conversion = yield* typedoc.convert(pkg);
			for (const warning of conversion.warnings) {
				yield* Effect.logWarning(warning).pipe(Effect.annotateLogs("package", pkg.name));
			}
			result.push(...renderPackage(pkg, conversion));
		}

		return result;
	});

/** Generates API reference pages and returns the packages it generated. */
export const generate = (options: Options) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const found = yield* discover(options.root, options.directories);
		const selected =
			options.packages === undefined
				? found
				: yield* Effect.forEach(options.packages, (name) => {
						const pkg = found.find((candidate) => candidate.name === name);

						return pkg === undefined
							? Effect.fail(
									new UnknownPackage({
										package: name,
										known: found.map((candidate) => candidate.name),
									}),
								)
							: Effect.succeed(pkg);
					});
		const rendered = yield* pages(selected, { index: options.packages === undefined });

		for (const pkg of selected) {
			yield* fs.remove(path.join(options.out, slugOf(pkg.name)), {
				recursive: true,
				force: true,
			});
		}
		for (const page of rendered) {
			const file = path.join(options.out, ...page.path.split("/"));
			yield* fs.makeDirectory(path.dirname(file), { recursive: true });
			yield* fs.writeFileString(file, page.contents);
		}

		return selected;
	});
