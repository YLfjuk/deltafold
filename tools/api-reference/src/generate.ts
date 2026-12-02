import { Array as Arr, Data, Effect, FileSystem, Order, Path } from "effect";

import * as PackageConfig from "./configs/package.ts";
import type { Package } from "./packages.ts";
import { discover } from "./packages.ts";
import type { Page, RenderOptions } from "./render.ts";
import { renderPackage } from "./render.ts";
import { TypeDoc } from "./typedoc.ts";

type CommonOptions = RenderOptions & {
	/** The workspace root. */
	readonly root: string;
	/** Workspace directories that hold packages, relative to `root`. Defaults to `packages`. */
	readonly directories?: ReadonlyArray<string>;
};

export type WorkspaceOptions = CommonOptions & {
	/** The directory that gets one directory per package, named by package id. */
	readonly out: string;
	/**
	 * Names or ids of the packages to generate. Without it, every package is generated
	 * and everything else in `out` is removed.
	 */
	readonly packages?: ReadonlyArray<string>;
};

export type PackageOptions = CommonOptions & {
	/** The name or id of the package. */
	readonly package: string;
	/** The directory the package's pages are written to. Everything else in it is removed. */
	readonly out: string;
};

export type Generated = {
	readonly packages: ReadonlyArray<Package>;
	/** Files whose contents changed, relative to `out`. */
	readonly written: ReadonlyArray<string>;
	/** Stale files and directories, relative to `out`. */
	readonly removed: ReadonlyArray<string>;
};

export class UnknownPackage extends Data.TaggedError(`${PackageConfig.name}/UnknownPackage`)<{
	readonly package: string;
	readonly known: ReadonlyArray<string>;
}> {}

/** Picks packages by name, or by id when no name matches. */
const select = (found: ReadonlyArray<Package>, selectors: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const matched = yield* Effect.forEach(selectors, (selector) => {
			const pkg =
				found.find((candidate) => candidate.name === selector) ??
				found.find((candidate) => candidate.id === selector);

			return pkg === undefined
				? Effect.fail(
						new UnknownPackage({
							package: selector,
							known: found.map((candidate) => candidate.name),
						}),
					)
				: Effect.succeed(pkg);
		});

		return found.filter((pkg) => matched.includes(pkg));
	});

/** Renders the pages of one package without writing them. */
export const pages = (pkg: Package, options: RenderOptions = {}) =>
	Effect.gen(function* () {
		const typedoc = yield* TypeDoc;
		const conversion = yield* typedoc.convert(pkg);
		for (const warning of conversion.warnings) {
			yield* Effect.logWarning(warning).pipe(Effect.annotateLogs("package", pkg.name));
		}

		return renderPackage(pkg, conversion, options);
	});

/**
 * Makes `dir` hold exactly the given pages. Files that already have the right contents
 * are left alone, so file watchers only see pages that changed.
 */
const sync = (dir: string, files: ReadonlyArray<Page>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const keep = new Set(
			files.flatMap((file) => {
				const segments = file.path.split("/");

				return segments.map((_, i) => segments.slice(0, i + 1).join("/"));
			}),
		);
		yield* fs.makeDirectory(dir, { recursive: true });
		const existing = (yield* fs.readDirectory(dir, { recursive: true })).map((file) =>
			file.replaceAll("\\", "/"),
		);
		// Parents sort before their contents, so removing a directory covers them.
		const removed: Array<string> = [];
		for (const file of Arr.sort(existing, Order.String)) {
			if (keep.has(file) || removed.some((parent) => file.startsWith(`${parent}/`))) continue;
			yield* fs.remove(path.join(dir, file), { recursive: true });
			removed.push(file);
		}
		const written: Array<string> = [];
		for (const file of files) {
			const target = path.join(dir, ...file.path.split("/"));
			const current = yield* fs
				.readFileString(target)
				.pipe(Effect.orElseSucceed(() => undefined));
			if (current === file.contents) continue;
			yield* fs.makeDirectory(path.dirname(target), { recursive: true });
			yield* fs.writeFileString(target, file.contents);
			written.push(file.path);
		}

		return { written, removed };
	});

const prefixed = (prefix: string, files: ReadonlyArray<string>) =>
	files.map((file) => `${prefix}/${file}`);

/** Generates packages into `<out>/<id>/`. */
export const generateWorkspace = (options: WorkspaceOptions) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const found = yield* discover(options.root, options.directories);
		const selected =
			options.packages === undefined ? found : yield* select(found, options.packages);
		// Render everything before writing, so a failed conversion leaves `out` untouched.
		const rendered = yield* Effect.forEach(selected, (pkg) =>
			pages(pkg, options).pipe(Effect.map((files) => ({ pkg, files }))),
		);

		if (options.packages === undefined) {
			const changes = yield* sync(
				options.out,
				rendered.flatMap(({ pkg, files }) =>
					files.map((file) => ({ ...file, path: `${pkg.id}/${file.path}` })),
				),
			);

			return { packages: selected, ...changes } satisfies Generated;
		}

		const written: Array<string> = [];
		const removed: Array<string> = [];
		for (const { pkg, files } of rendered) {
			const changes = yield* sync(path.join(options.out, pkg.id), files);
			written.push(...prefixed(pkg.id, changes.written));
			removed.push(...prefixed(pkg.id, changes.removed));
		}

		return { packages: selected, written, removed } satisfies Generated;
	});

/** Generates one package straight into `out`. */
export const generatePackage = (options: PackageOptions) =>
	Effect.gen(function* () {
		const found = yield* discover(options.root, options.directories);
		const selected = yield* select(found, [options.package]);
		const changes = yield* Effect.forEach(selected, (pkg) =>
			pages(pkg, options).pipe(Effect.flatMap((files) => sync(options.out, files))),
		);

		return {
			packages: selected,
			written: changes.flatMap((change) => change.written),
			removed: changes.flatMap((change) => change.removed),
		} satisfies Generated;
	});
