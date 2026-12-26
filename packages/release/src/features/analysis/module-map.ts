import { Predicate } from "effect";
import type { Project } from "typescript/async";

/** The fields of a `package.json` that map specifiers to files. */
export type ModuleMap = {
	readonly name: unknown;
	readonly main: unknown;
	readonly exports: unknown;
	readonly imports: unknown;
};

export const readModuleMap = (text: string): ModuleMap | undefined => {
	try {
		const parsed: unknown = JSON.parse(text);

		if (!Predicate.isObject(parsed)) return undefined;

		const { exports, imports, main, name }: { readonly [key: string]: unknown } = parsed;

		return { name, main, exports, imports };
	} catch {
		return undefined;
	}
};

/** Every path in a mapping, whatever its conditions. */
const leavesOf = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];

	return Array.isArray(value) || Predicate.isObject(value)
		? Object.values(value).flatMap(leavesOf)
		: [];
};

const lookup = (mapping: object, key: string) =>
	Object.entries(mapping).flatMap(([pattern, value]) => {
		if (pattern === key) return leavesOf(value);

		const [start = "", end] = pattern.split("*");

		if (
			end === undefined ||
			!key.startsWith(start) ||
			!key.endsWith(end) ||
			key.length < start.length + end.length
		)
			return [];

		const captured = key.slice(start.length, key.length - end.length);

		return leavesOf(value).map((target) => target.replaceAll("*", () => captured));
	});

/**
 * The files that a specifier can load through a package's `exports`, `main`, or `imports`,
 * relative to the package. It includes the targets of every condition and matching pattern.
 */
export const targetsOf = (
	{ exports, imports, main, name }: ModuleMap,
	specifier: string,
): ReadonlyArray<string> => {
	if (specifier.startsWith("#"))
		return Predicate.isObject(imports) ? lookup(imports, specifier) : [];

	if (typeof name !== "string" || (specifier !== name && !specifier.startsWith(`${name}/`)))
		return [];

	const key = `.${specifier.slice(name.length)}`;

	if (exports === undefined || exports === null)
		return key === "." ? [typeof main === "string" ? main : "index.js"] : [key];

	const hasPaths =
		Predicate.isObject(exports) && Object.keys(exports).some((path) => path.startsWith("."));

	if (hasPaths) return lookup(exports, key);

	return key === "." ? leavesOf(exports) : [];
};

/** Whether a specifier starts like an alias, whatever the project. */
export const hasAliasPrefix = (specifier: string) => /^(?:#|@\/|~)/.test(specifier);

/** Whether a specifier looks like an alias from `paths` or a package's `imports`. */
export const isAliasLike = ({ program }: Project, specifier: string) =>
	hasAliasPrefix(specifier) ||
	Object.keys(program.getCompilerOptions().paths ?? {}).some((pattern) => {
		const [start = "", end] = pattern.split("*");

		return end === undefined
			? specifier === pattern
			: specifier.startsWith(start) && specifier.endsWith(end);
	});
