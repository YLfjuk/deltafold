import { Effect, FileSystem, Predicate, Struct } from "effect";
import type { PlatformError } from "effect";

import { Package } from "deltafold";
import type { Adapter } from "../../foundation/adapter.ts";
import { issue, PrepareError } from "../../foundation/error.ts";
import type { Issue } from "../../foundation/error.ts";
import { bind, rootOf } from "./bindings.ts";
import { globAll } from "./glob.ts";
import { paths } from "./paths.ts";
import { isPackageRegistration } from "./registration.ts";
import type { Workspace, WorkspacePackage } from "./workspace.ts";

/** @since @next */
export type DiscoverOptions<E, R> = {
	/** Defaults to the working directory. */
	readonly root?: string;
	/** Handles every package that does not name its own adapter, and unregistered manifests. */
	readonly adapter: Adapter;
	/**
	 * Glob patterns of registration modules, relative to the root. Each must match only
	 * `.deltafold/package.ts` files. Defaults to every one in the workspace.
	 */
	readonly include?: ReadonlyArray<string>;
	/** Glob patterns to skip. `node_modules` and `.git` are always skipped. */
	readonly exclude?: ReadonlyArray<string>;
	/** Imports the module at `path`, which starts with `root`, and returns its exports. */
	readonly load: (path: string) => Effect.Effect<unknown, E, R>;
};

const registrationPath = /^(?:(.+)\/)?\.deltafold\/package\.ts$/;
const skipped = ["**/node_modules", "**/.git"];

/**
 * Finds `.deltafold/package.ts` modules. Each must export a package model, or the result of
 * `definePackage`, as its default. The directory that holds `.deltafold` becomes the package
 * directory.
 *
 * @example
 * ```ts
 * const workspace = Workspace.discover({
 * 	root,
 * 	adapter: Npm,
 * 	exclude: ["examples/**"],
 * 	load: (path) => Effect.tryPromise(() => import(pathToFileURL(path).href)),
 * });
 * ```
 *
 * @since @next
 */
export const discover = <E, R>(
	options: DiscoverOptions<E, R>,
): Effect.Effect<
	Workspace,
	E | PrepareError | PlatformError.PlatformError,
	R | FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const location = paths(rootOf(options));
		const issues: Array<Issue> = [];
		const patterns = (globs: ReadonlyArray<string>) =>
			globs.flatMap((glob) => {
				const pattern = location.fromRoot(glob);

				if (typeof pattern === "string") return pattern;

				issues.push(pattern);
				return [];
			});
		const include = patterns(options.include ?? ["**/.deltafold/package.ts"]);
		const exclude = [...patterns(options.exclude ?? []), ...skipped];
		const packages: Array<WorkspacePackage> = [];
		const reads = new Map<string, string>();
		const matched = yield* globAll(fs, location, include, exclude);

		for (const path of matched) {
			const match = registrationPath.exec(path);

			if (match === null) {
				issues.push(
					issue(
						"InvalidRegistration",
						`${path} is not a .deltafold/package.ts file, so it has no package directory.`,
						[path],
					),
				);
				continue;
			}

			const fsPath = location.toFs(path);
			reads.set(path, yield* fs.readFileString(fsPath));
			const loaded = yield* options.load(fsPath);
			const exported = Predicate.isObject(loaded) ? loaded.default : undefined;
			const registration = Package.isPackage(exported)
				? { package: exported }
				: isPackageRegistration(exported)
					? Struct.omit(exported, ["_tag"])
					: undefined;

			if (registration === undefined) {
				issues.push(
					issue(
						"InvalidRegistration",
						`${path} must export a package or definePackage(...) as its default.`,
						[path],
					),
				);
				continue;
			}

			packages.push({ ...registration, dir: match[1] ?? "" });
		}

		const workspace: Workspace = {
			...rootOf(options),
			_tag: "Workspace",
			adapter: options.adapter,
			packages,
			discovered: { reads, globs: [{ pattern: include, exclude, matched }] },
		};
		issues.push(...bind(workspace).issues);

		if (issues.length > 0) return yield* new PrepareError({ issues });

		return workspace;
	}).pipe(Effect.withSpan("Workspace.discover"));
