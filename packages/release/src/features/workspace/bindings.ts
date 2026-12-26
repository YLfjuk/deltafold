import type { Package } from "deltafold";
import type { ManifestHandler } from "../../foundation/adapter.ts";
import type { RangeHandler } from "../../foundation/dependency.ts";
import { issue } from "../../foundation/error.ts";
import type { Issue } from "../../foundation/error.ts";
import type { ReleaseGroup } from "../planning/index.ts";
import { join, paths } from "./paths.ts";
import type { PackageOptions } from "./registration.ts";
import type { Workspace } from "./workspace.ts";

type Binding = {
	readonly dir: string;
	readonly package: Package.Package<any>;
	readonly requirements: NonNullable<PackageOptions["requirements"]>;
	readonly manifest: ManifestHandler;
	readonly ranges: RangeHandler;
	/** Workspace-relative paths. */
	readonly files: ReleaseGroup.Files;
};

/** The locations and handlers a workspace chose for its packages. */
export type Bindings = {
	readonly root: string | undefined;
	readonly packages: ReadonlyMap<string, Binding>;
	/** Handles manifests that no package registered. */
	readonly manifest: ManifestHandler;
	readonly ranges: RangeHandler;
};

export const rootOf = ({ root }: { readonly root?: string | undefined }) =>
	root === undefined ? {} : { root };

/**
 * Copies what it reads, so changing the workspace object later does not change which files a
 * plan edits. Reports each duplicate package and path outside the root.
 */
export const bind = (
	workspace: Workspace,
): { readonly bindings: Bindings; readonly issues: ReadonlyArray<Issue> } => {
	const location = paths(rootOf(workspace));
	const packages = new Map<string, Binding>();
	const issues: Array<Issue> = [];

	for (const registration of workspace.packages) {
		const { dir, package: pkg, requirements = [] } = registration;
		const adapter = registration.adapter ?? workspace.adapter;
		const handler = registration.manifest ?? adapter.manifest();
		const manifest = location.fromRoot(join(dir, handler.path));
		const versions = location.fromRoot(join(dir, ".deltafold/versions"));
		const existing = packages.get(pkg.name);

		if (typeof manifest !== "string") issues.push(manifest);

		if (typeof versions !== "string") issues.push(versions);

		if (typeof manifest !== "string" || typeof versions !== "string") continue;

		if (existing !== undefined) {
			issues.push(
				issue(
					"DuplicatePackage",
					`${pkg.name} is registered in "${existing.dir}" and "${dir}". Register each package once.`,
					[pkg.name, existing.dir, dir],
				),
			);
			continue;
		}

		packages.set(pkg.name, {
			dir,
			package: pkg,
			requirements: [...requirements],
			manifest: handler,
			ranges: registration.ranges ?? adapter.ranges,
			files: { manifest, versions, index: true },
		});
	}

	return {
		bindings: {
			root: workspace.root,
			packages,
			manifest: workspace.adapter.manifest(),
			ranges: workspace.adapter.ranges,
		},
		issues,
	};
};
