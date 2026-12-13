import type { Package, Version } from "deltafold";

/**
 * The versions of a package's history that no other version descends from.
 *
 * @example
 * ```ts
 * heads(widgets).map((version) => version.id); // ["2.0.0", "1.5.3"]
 * ```
 *
 * @since @next
 */
export const heads = (pkg: Package.Package<any>): ReadonlyArray<Version.Version> => {
	const parents = new Set(pkg.history.versions.flatMap((version) => version.previous?.id ?? []));

	return pkg.history.versions.filter((version) => !parents.has(version.id));
};
