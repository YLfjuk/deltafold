import { Array as Arr, Predicate, Result, Struct } from "effect";

import { Package, Version } from "deltafold";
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

const isOptional = (value: unknown, is: (value: unknown) => boolean) =>
	value === undefined || is(value);

const isModel = (value: unknown) =>
	Package.isPackage(value) &&
	Predicate.isString(value.name) &&
	Predicate.isObject(value.history) &&
	Array.isArray(value.history.versions) &&
	value.history.versions.every(Version.isVersion);

const isManifestHandler = (value: unknown) =>
	Predicate.isObject(value) &&
	Predicate.isString(value.name) &&
	Predicate.isString(value.path) &&
	Array.isArray(value.kinds) &&
	value.kinds.every(Predicate.isString) &&
	Predicate.isFunction(value.read) &&
	Predicate.isFunction(value.setRange) &&
	isOptional(value.setVersion, Predicate.isFunction) &&
	isOptional(value.followUp, Predicate.isString);

const isRangeHandler = (value: unknown) =>
	Predicate.isObject(value) &&
	Predicate.isFunction(value.check) &&
	Predicate.isFunction(value.rewrite);

const isAdapter = (value: unknown): value is Adapter =>
	Predicate.isObject(value) &&
	Predicate.isFunction(value.manifest) &&
	isRangeHandler(value.ranges);

const isRequirement = (value: unknown) =>
	Predicate.isObject(value) &&
	(Predicate.isString(value.dependency) || isModel(value.dependency)) &&
	isOptional(value.kind, Predicate.isString) &&
	isOptional(value.range, Predicate.isString);

const isValidByField = {
	package: isModel,
	adapter: (value) => isOptional(value, isAdapter),
	manifest: (value) => isOptional(value, isManifestHandler),
	ranges: (value) => isOptional(value, isRangeHandler),
	requirements: (value) =>
		isOptional(value, (list) => Array.isArray(list) && list.every(isRequirement)),
} satisfies Record<string, (value: unknown) => boolean>;

const invalidFields = (value: object) =>
	Object.entries(isValidByField).flatMap(([field, isValid]) =>
		isValid(Reflect.get(value, field)) ? [] : field,
	);

const isRegistration = (
	value: object,
): value is PackageOptions & { readonly package: Package.Package<any> } =>
	invalidFields(value).length === 0;

// The factory comes from a loaded module, so it can throw or return anything. `undefined`
// would pass as an omitted `manifest`, so it becomes `null`.
const createManifestHandler = (adapter: unknown): unknown => {
	if (!isAdapter(adapter)) return null;

	try {
		return adapter.manifest() ?? null;
	} catch {
		return null;
	}
};

/**
 * Checks a module's default export. A failure completes a sentence about the module. The
 * result keeps the handler its adapter created, so binding does not create another one.
 */
export const parseRegistration = (exported: unknown) => {
	const registration = Package.isPackage(exported)
		? { package: exported }
		: Predicate.isTagged(exported, "PackageRegistration")
			? Struct.omit(exported, ["_tag"])
			: undefined;

	if (registration === undefined)
		return Result.fail("must export a package or definePackage(...) as its default");

	const adapter: unknown = Reflect.get(registration, "adapter");
	const usesAdapter =
		adapter !== undefined && Reflect.get(registration, "manifest") === undefined;
	const candidate = usesAdapter
		? { ...registration, manifest: createManifestHandler(adapter) }
		: registration;

	if (isRegistration(candidate)) return Result.succeed(candidate);

	const fields = invalidFields(candidate).map((field) =>
		field === "manifest" && usesAdapter ? "adapter" : field,
	);

	return Result.fail(
		`registers a package with an invalid value for ${Arr.dedupe(fields).join(", ")}`,
	);
};
