import type { Package } from "deltafold";
import type { Adapter } from "../../foundation/adapter.ts";
import type { PackageOptions } from "./registration.ts";
import type { Snapshot } from "./resolve.ts";

export { discover } from "./discover.ts";
export type { DiscoverOptions } from "./discover.ts";
export { resolveWorkspace as resolve } from "./resolve.ts";
export type {
	WorkspaceResolved as Resolved,
	WorkspaceResolveOptions as ResolveOptions,
} from "./resolve.ts";

/** @since @next */
export type WorkspacePackage = PackageOptions & {
	/** The package directory, relative to the workspace root. `""` is the root itself. */
	readonly dir: string;
	readonly package: Package.Package<any>;
};

/** @since @next */
export type Config = {
	/** Defaults to the working directory. Pass an absolute root to accept absolute paths. */
	readonly root?: string;
	/** Handles every package that does not name its own adapter, and unregistered manifests. */
	readonly adapter: Adapter;
	readonly packages: ReadonlyArray<WorkspacePackage>;
};

/**
 * Where packages live and which adapter handles each one. Release groups decide separately
 * which packages release together.
 *
 * @since @next
 */
export type Workspace = Config & {
	readonly _tag: "Workspace";
	/** The registration modules `discover` read, so preparation can refuse when they change. */
	readonly discovered?: Pick<Snapshot, "reads" | "globs">;
};

/**
 * Describes a workspace without discovery. Checks nothing: `Workspace.resolve` reports
 * duplicate packages and paths outside the root.
 *
 * @example
 * ```ts
 * const workspace = Workspace.make({
 * 	adapter: Npm,
 * 	packages: [
 * 		{ dir: "packages/widgets", package: widgets },
 * 		{ dir: "crates/parser", package: parser, adapter: Cargo },
 * 	],
 * });
 * ```
 *
 * @since @next
 */
export const make = (config: Config): Workspace => ({ ...config, _tag: "Workspace" });
