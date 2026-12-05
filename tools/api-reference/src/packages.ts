import { Array as Arr, Effect, FileSystem, Order, Path, Schema } from "effect";

import { sourceConditions } from "./configs/conditions.ts";
import * as PackageConfig from "./configs/package.ts";

/** A public entry point of a package, read from `package.json#exports`. */
export type Entry = {
	/** The `exports` key, such as `.` or `./changelog`. */
	readonly subpath: string;
	/** What consumers import, such as `deltafold/changelog`. */
	readonly specifier: string;
	/** The TypeScript source behind the entry point, relative to the package directory. */
	readonly source: string;
};

export type Package = {
	/** The package directory's name, such as `release`. */
	readonly id: string;
	readonly name: string;
	readonly description: string | undefined;
	readonly dir: string;
	readonly entries: ReadonlyArray<Entry>;
};

export class ManifestError extends Schema.TaggedError<
	ManifestError,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/ManifestError`, {
	path: Schema.String,
	message: Schema.String,
	cause: Schema.optionalKey(Schema.Unknown),
}) {}

export class DuplicatePackageId extends Schema.TaggedError<
	DuplicatePackageId,
	{ readonly brand: unique symbol }
>()(`${PackageConfig.name}/DuplicatePackageId`, {
	id: Schema.String,
	dirs: Schema.Array(Schema.String),
}) {}

const ManifestSchema = Schema.Struct({
	name: Schema.String,
	description: Schema.optionalKey(Schema.String),
	exports: Schema.optionalKey(Schema.Unknown),
});

type Manifest = typeof ManifestSchema.Type;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isSource = (target: string) => /\.[cm]?tsx?$/.test(target) && !/\.d\.[cm]?tsx?$/.test(target);

/**
 * The first TypeScript source a target resolves to. The given conditions win over the
 * others, which are tried in declaration order.
 */
const sourceOf = (target: unknown, conditions: ReadonlyArray<string>): string | undefined => {
	if (typeof target === "string") return isSource(target) ? target : undefined;
	if (Array.isArray(target)) {
		for (const fallback of target) {
			const source = sourceOf(fallback, conditions);
			if (source !== undefined) return source;
		}

		return undefined;
	}
	if (!isRecord(target)) return undefined;

	const keys = [...conditions.filter((key) => key in target), ...Object.keys(target)];
	for (const key of keys) {
		const source = sourceOf(target[key], conditions);
		if (source !== undefined) return source;
	}

	return undefined;
};

/**
 * Reads the public entry points from a manifest. `./package.json`, pattern subpaths, and
 * targets with no TypeScript source are not entry points.
 */
export const entriesOf = (
	manifest: Manifest,
	conditions: ReadonlyArray<string> = sourceConditions,
): ReadonlyArray<Entry> => {
	const { exports } = manifest;
	if (exports === undefined) return [];

	const subpaths =
		isRecord(exports) && Object.keys(exports).some((key) => key.startsWith("."))
			? exports
			: { ".": exports };

	return Object.entries(subpaths).flatMap(([subpath, target]) => {
		if (subpath === "./package.json" || subpath.includes("*") || subpath.endsWith("/")) {
			return [];
		}
		if (subpath !== "." && !subpath.startsWith("./")) return [];
		const source = sourceOf(target, conditions);
		if (source === undefined) return [];

		return {
			subpath,
			specifier: subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`,
			source: source.replace(/^\.\//, ""),
		};
	});
};

/** Reads the package in `input`, resolved against the working directory. */
export const read = (input: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = path.resolve(input);
		const manifestPath = path.join(dir, "package.json");
		const text = yield* fs
			.readFileString(manifestPath)
			.pipe(
				Effect.mapError(
					(cause) =>
						new ManifestError({ path: manifestPath, message: "Cannot read", cause }),
				),
			);
		const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(ManifestSchema))(
			text,
		).pipe(
			Effect.mapError(
				(cause) =>
					new ManifestError({ path: manifestPath, message: "Invalid manifest", cause }),
			),
		);

		return {
			id: path.basename(dir),
			name: manifest.name,
			description: manifest.description,
			dir,
			entries: entriesOf(manifest),
		} satisfies Package;
	});

/**
 * Finds the packages with public entry points in the given directories of a workspace,
 * sorted by id.
 */
export const discover = (root: string, directories: ReadonlyArray<string> = ["packages"]) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const packages: Array<Package> = [];
		for (const directory of directories) {
			const parent = path.join(root, directory);
			const names = yield* fs.readDirectory(parent);
			for (const name of names) {
				const dir = path.join(parent, name);
				if (!(yield* fs.exists(path.join(dir, "package.json")))) continue;
				const found = yield* read(dir);
				if (found.entries.length > 0) packages.push(found);
			}
		}

		for (const pkg of packages) {
			const dirs = packages.flatMap((other) => (other.id === pkg.id ? other.dir : []));
			if (dirs.length > 1) return yield* new DuplicatePackageId({ id: pkg.id, dirs });
		}

		return Arr.sortWith(packages, (pkg) => pkg.id, Order.String);
	});
