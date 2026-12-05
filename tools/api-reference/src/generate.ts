import type { PlatformError } from "effect";
import { Array as Arr, Effect, FileSystem, Order, Path, Schema } from "effect";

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

export class UnknownPackage extends Schema.TaggedError<
	UnknownPackage,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/UnknownPackage`, {
	package: Schema.String,
	known: Schema.Array(Schema.String),
}) {
	override get message() {
		return `Unknown package "${this.package}". Known packages: ${this.known.join(", ")}`;
	}
}

/**
 * Two pages of a package would share a path, or one would stand where another needs a
 * directory. Paths are compared without case.
 */
export class DuplicatePage extends Schema.TaggedError<
	DuplicatePage,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/DuplicatePage`, {
	package: Schema.String,
	paths: Schema.Array(Schema.String),
}) {
	override get message() {
		return `${this.package} renders pages that collide: ${this.paths.join(" and ")}`;
	}
}

/** The output path is empty or holds a link, so generation would touch files outside it. */
export class OutputError extends Schema.TaggedError<
	OutputError,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/OutputError`, { path: Schema.String, reason: Schema.String }) {
	override get message() {
		return `${this.path === "" ? "The output directory" : this.path} ${this.reason}`;
	}
}

/** Fails for an empty output path, which would otherwise resolve to the working directory. */
export const requireOutput = (out: string) =>
	out.trim() === ""
		? Effect.fail(new OutputError({ path: out, reason: "must not be empty" }))
		: Effect.void;

const ancestorsOf = (file: string) => {
	const segments = file.split("/");

	return segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join("/"));
};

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
export const pages = Effect.fn(`${PackageConfig.name}/pages`)(function* (
	pkg: Package,
	options: RenderOptions = {},
) {
	const typedoc = yield* TypeDoc;
	const conversion = yield* typedoc.convert(pkg);
	for (const warning of conversion.warnings) {
		yield* Effect.logWarning(warning).pipe(Effect.annotateLogs("package", pkg.name));
	}
	const rendered = renderPackage(pkg, conversion, options);
	// Some file systems ignore case, so `./Sample` and `./sample` would share a file.
	const files = new Map<string, string>();
	const directories = new Map<string, string>();
	for (const page of rendered) {
		const key = page.path.toLowerCase();
		const other = files.get(key) ?? directories.get(key);
		if (other !== undefined) {
			return yield* new DuplicatePage({ package: pkg.name, paths: [other, page.path] });
		}
		files.set(key, page.path);
		for (const ancestor of ancestorsOf(key)) {
			const file = files.get(ancestor);
			if (file !== undefined) {
				return yield* new DuplicatePage({
					package: pkg.name,
					paths: [file, page.path],
				});
			}
			directories.set(ancestor, page.path);
		}
	}

	return rendered;
});

/**
 * Makes the entries of `dir` that it owns hold exactly the given pages. Files that already
 * have the right contents are left alone, so file watchers only see pages that changed.
 * Stale files are removed after the pages are written, except where they stand in the way
 * of a page.
 */
const sync = (
	dir: string,
	files: ReadonlyArray<Page>,
	owns: (file: string) => boolean = () => true,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const pageFiles = new Set(files.map((file) => file.path));
		const directories = new Set(files.flatMap((file) => ancestorsOf(file.path)));
		const absoluteOf = (file: string) => path.join(dir, ...file.split("/"));
		yield* fs.makeDirectory(dir, { recursive: true });
		const root = yield* fs.realPath(dir);
		// Where each page path that already exists resolves. A file system that ignores case
		// resolves `widgets` to a stored `Widgets`, so entries are matched by this, not by name.
		const targets = new Map<string, string>();
		for (const file of [...directories, ...pageFiles]) {
			const real = yield* fs
				.realPath(absoluteOf(file))
				.pipe(Effect.orElseSucceed(() => undefined));
			if (real !== undefined) targets.set(real, file);
		}
		const pagePaths = new Set([...directories, ...pageFiles].map((file) => file.toLowerCase()));
		const conflicts: Array<string> = [];
		const stale: Array<string> = [];
		type Kind = "skip" | "stale" | "conflict" | "keep" | "visit";
		const classify = (
			file: string,
		): Effect.Effect<Kind, OutputError | PlatformError.PlatformError> =>
			Effect.gen(function* () {
				const real = yield* fs
					.realPath(absoluteOf(file))
					.pipe(Effect.orElseSucceed(() => undefined));
				if (real === undefined) {
					if (!owns(file) && !pagePaths.has(file.toLowerCase())) return "skip";

					return yield* new OutputError({
						path: absoluteOf(file),
						reason: "cannot be resolved, so it may be a broken link",
					});
				}
				const target = targets.get(real);
				if (target === undefined && !owns(file)) return "skip";
				// A link could lead removal or writes outside `dir`.
				if (real !== path.join(root, ...file.split("/"))) {
					return yield* new OutputError({ path: absoluteOf(file), reason: "is a link" });
				}
				const { type } = yield* fs.stat(absoluteOf(file));
				if (target === undefined) return "stale";
				// Replace an entry spelled in another case, so the output keeps page names.
				if (target !== file || type !== (pageFiles.has(file) ? "File" : "Directory")) {
					return "conflict";
				}

				return type === "Directory" ? "visit" : "keep";
			});
		// Walks only into directories that pages need, so other packages' directories stay unlisted.
		const visit = (
			parent: string,
		): Effect.Effect<void, OutputError | PlatformError.PlatformError> =>
			Effect.gen(function* () {
				const names = yield* fs.readDirectory(parent === "" ? dir : absoluteOf(parent));
				for (const name of Arr.sort(names, Order.String)) {
					const file = parent === "" ? name : `${parent}/${name}`;
					const kind = yield* classify(file);
					if (kind === "stale") stale.push(file);
					else if (kind === "conflict") conflicts.push(file);
					else if (kind === "visit") yield* visit(file);
				}
			});
		yield* visit("");

		for (const file of conflicts) yield* fs.remove(absoluteOf(file), { recursive: true });
		const written: Array<string> = [];
		for (const file of files) {
			const target = absoluteOf(file.path);
			const current = yield* fs
				.readFileString(target)
				.pipe(Effect.orElseSucceed(() => undefined));
			if (current === file.contents) continue;
			yield* fs.makeDirectory(path.dirname(target), { recursive: true });
			yield* fs.writeFileString(target, file.contents);
			written.push(file.path);
		}
		for (const file of stale) yield* fs.remove(absoluteOf(file), { recursive: true });

		return { written, removed: Arr.sort([...conflicts, ...stale], Order.String) };
	});

/** Generates packages into `<out>/<id>/`. */
export const generateWorkspace = Effect.fn(`${PackageConfig.name}/generateWorkspace`)(function* (
	options: WorkspaceOptions,
) {
	yield* requireOutput(options.out);
	const found = yield* discover(options.root, options.directories);
	const selected =
		options.packages === undefined ? found : yield* select(found, options.packages);
	// Render everything before writing, so a failed conversion leaves `out` untouched.
	const rendered = yield* Effect.forEach(selected, (pkg) =>
		pages(pkg, options).pipe(
			Effect.map((files) =>
				files.map((file) => ({ ...file, path: `${pkg.id}/${file.path}` })),
			),
		),
	);
	const ids = selected.map((pkg) => pkg.id);
	// A filtered run owns only the selected packages' directories.
	const owns =
		options.packages === undefined
			? () => true
			: (file: string) => ids.some((id) => file === id || file.startsWith(`${id}/`));
	const changes = yield* sync(options.out, rendered.flat(), owns);

	return { packages: selected, ...changes } satisfies Generated;
});

/** Generates one package straight into `out`. */
export const generatePackage = Effect.fn(`${PackageConfig.name}/generatePackage`)(function* (
	options: PackageOptions,
) {
	yield* requireOutput(options.out);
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
