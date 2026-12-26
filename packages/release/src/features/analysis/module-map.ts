import { Predicate } from "effect";
import type { Project } from "typescript/async";

import { spellingsOf } from "./mentions.ts";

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

/** Every string value in a mapping, whatever its conditions. */
const leavesOf = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];

	return Array.isArray(value) || Predicate.isObject(value)
		? Object.values(value).flatMap(leavesOf)
		: [];
};

type Rule = {
	readonly key: string;
	readonly value: unknown;
	readonly captured: string | undefined;
	/** Whether Node adds a missing extension or an index. It does not for `exports` and `imports`. */
	readonly isLoose: boolean;
};

const lookup = (mapping: object, key: string): ReadonlyArray<Rule> =>
	Object.entries(mapping).flatMap(([pattern, value]): ReadonlyArray<Rule> => {
		if (pattern === key) return [{ key, value, captured: undefined, isLoose: false }];

		const [start = "", end] = pattern.split("*");

		if (
			end === undefined ||
			!key.startsWith(start) ||
			!key.endsWith(end) ||
			key.length < start.length + end.length
		)
			return [];

		return [
			{
				key: pattern,
				value,
				captured: key.slice(start.length, key.length - end.length),
				isLoose: false,
			},
		];
	});

const hasPaths = (exports: unknown): exports is object =>
	Predicate.isObject(exports) && Object.keys(exports).some((path) => path.startsWith("."));

const mainOf = (main: unknown) => (typeof main === "string" ? main : "index.js");

/** The entries of a manifest that apply to a specifier. */
export const rulesOf = (
	{ exports, imports, main, name }: ModuleMap,
	specifier: string,
): ReadonlyArray<Rule> => {
	if (specifier.startsWith("#"))
		return Predicate.isObject(imports) ? lookup(imports, specifier) : [];

	if (typeof name !== "string" || (specifier !== name && !specifier.startsWith(`${name}/`)))
		return [];

	const key = `.${specifier.slice(name.length)}`;

	if (exports === undefined || exports === null)
		return [
			{ key, value: key === "." ? mainOf(main) : key, captured: undefined, isLoose: true },
		];

	if (hasPaths(exports)) return lookup(exports, key);

	return key === "." ? [{ key, value: exports, captured: undefined, isLoose: false }] : [];
};

const pathsOf = ({ captured, isLoose, value }: Rule) =>
	leavesOf(value).flatMap((target) =>
		spellingsOf(captured === undefined ? target : target.replaceAll("*", () => captured)).map(
			(path) => ({ path, isLoose }),
		),
	);

/**
 * The files that a specifier can load through a package's `exports`, `main`, or `imports`,
 * relative to the package. It includes the targets of every condition and matching pattern.
 * A target is a URL, so it can have a query or a fragment.
 */
export const targetsOf = (manifest: ModuleMap, specifier: string) =>
	rulesOf(manifest, specifier).flatMap(pathsOf);

/**
 * The one rule that decides where a specifier leads. Node takes an exact key first, and then
 * the pattern with the longest start. A wildcard cannot be empty.
 */
const selectedRuleOf = (manifest: ModuleMap, specifier: string) => {
	let selected: Rule | undefined;

	for (const rule of rulesOf(manifest, specifier)) {
		if (rule.captured === "") continue;

		const [start = ""] = rule.key.split("*");
		const [best = ""] = selected?.key.split("*") ?? [];

		if (
			selected === undefined ||
			rule.captured === undefined ||
			(selected.captured !== undefined &&
				(start.length > best.length ||
					(start.length === best.length && rule.key.length > selected.key.length)))
		)
			selected = rule;
	}

	return selected;
};

/**
 * The targets of the rule that decides where a specifier leads, for every condition. Each
 * target has the ways to read it.
 */
export const selectedTargetsOf = (manifest: ModuleMap, specifier: string) => {
	const selected = selectedRuleOf(manifest, specifier);

	return selected === undefined
		? []
		: leavesOf(selected.value).map((value) => pathsOf({ ...selected, value }));
};

const hasNull = (value: unknown): boolean =>
	value === null ||
	((Array.isArray(value) || Predicate.isObject(value)) && Object.values(value).some(hasNull));

/** Whether a manifest keeps a specifier from loading, at least for one condition. */
export const isBlocked = (manifest: ModuleMap, specifier: string) =>
	rulesOf(manifest, specifier).length > 0 &&
	hasNull(selectedRuleOf(manifest, specifier)?.value ?? null);

/** Every specifier that a manifest maps, with a target. Both can hold the wildcard `*`. */
export const mappingsOf = ({ exports, imports, main, name }: ModuleMap) => {
	const entries: Array<readonly [specifier: string, value: unknown]> = Predicate.isObject(imports)
		? Object.entries(imports)
		: [];

	if (typeof name === "string") {
		if (exports === undefined || exports === null) entries.push([name, mainOf(main)]);
		else if (hasPaths(exports))
			entries.push(
				...Object.entries(exports).map(
					([path, value]) => [`${name}${path.slice(1)}`, value] as const,
				),
			);
		else entries.push([name, exports]);
	}

	return entries.flatMap(([specifier, value]) =>
		leavesOf(value)
			.flatMap(spellingsOf)
			.map((target) => ({ specifier, target })),
	);
};

/** Whether a specifier starts like an alias, whatever the project. */
export const hasAliasPrefix = (specifier: string) => /^(?:#|@\/|~)/.test(specifier);

/** Whether a pattern in the `paths` of a project matches a specifier. */
export const matchesPaths = ({ program }: Project, specifier: string) =>
	Object.keys(program.getCompilerOptions().paths ?? {}).some((pattern) => {
		const [start = "", end] = pattern.split("*");

		return end === undefined
			? specifier === pattern
			: specifier.startsWith(start) && specifier.endsWith(end);
	});

/** Whether a specifier looks like an alias from `paths` or a package's `imports`. */
export const isAliasLike = (project: Project, specifier: string) =>
	hasAliasPrefix(specifier) || matchesPaths(project, specifier);
