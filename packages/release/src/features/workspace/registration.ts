import { Predicate } from "effect";

import type { Package } from "deltafold";
import type { Adapter, ManifestHandler } from "../../foundation/adapter.ts";
import type { RangeHandler } from "../../foundation/dependency.ts";
import type { DependentsPolicy } from "../planning/index.ts";

/** @since @next */
export type PackageOptions = {
	/** Replaces the workspace adapter for this package. */
	readonly adapter?: Adapter;
	/**
	 * Replaces the adapter's manifest handler, such as
	 * `Npm.manifest({ path: "package.template.json" })`.
	 */
	readonly manifest?: ManifestHandler;
	/** Replaces the adapter's range handler for this package's own dependencies. */
	readonly ranges?: RangeHandler;
	/**
	 * Dependencies of this package that its manifest does not declare. They merge with the
	 * ones it does.
	 */
	readonly requirements?: ReadonlyArray<
		Pick<DependentsPolicy.Requirement, "dependency" | "kind" | "range">
	>;
};

/** @since @next */
export type PackageRegistration<P extends Package.Package<any> = Package.Package<any>> =
	PackageOptions & {
		readonly _tag: "PackageRegistration";
		readonly package: P;
	};

/**
 * Registers a package with settings of its own. A package without any can export its model
 * as the default instead. Registering a package does not add it to a release group.
 *
 * @example
 * ```ts
 * // packages/widgets/.deltafold/package.ts
 * export const widgets = Package.make("@acme/widgets", { history });
 *
 * export default definePackage(widgets, {
 * 	requirements: [{ dependency: "@acme/codegen", kind: "build" }],
 * });
 * ```
 *
 * @since @next
 */
export const definePackage = <const P extends Package.Package<any>>(
	pkg: P,
	options: PackageOptions = {},
): PackageRegistration<P> => ({ ...options, _tag: "PackageRegistration", package: pkg });

export const isPackageRegistration = (value: unknown): value is PackageRegistration =>
	Predicate.isTagged(value, "PackageRegistration");
