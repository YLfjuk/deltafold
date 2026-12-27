import { Predicate } from "effect";
import type { Project } from "typescript/async";

import { ReleaseSource } from "../workspace/index.ts";
import { spellingsOf } from "./mentions.ts";
import { isDeclarationFile, isRelative } from "./syntax.ts";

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

		// Node ignores `exports` of any other type, such as a number.
		return {
			name,
			main,
			exports: ["string", "object"].includes(typeof exports) ? exports : undefined,
			imports,
		};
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

/** The entry of a package without `exports`. Node takes an empty `main` for none. */
export const mainOf = (main: unknown) =>
	typeof main === "string" && main !== "" ? main : undefined;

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
			{
				key,
				value: key === "." ? (mainOf(main) ?? "index.js") : key,
				captured: undefined,
				isLoose: true,
			},
		];

	if (hasPaths(exports)) return lookup(exports, key);

	return key === "." ? [{ key, value: exports, captured: undefined, isLoose: false }] : [];
};

/** Whether a rule is only for names with a query. A bundler drops the query, so it uses no such rule. */
const hasQuery = ({ key }: Rule) => /.[?#]/.test(key);

/**
 * Whether a missing target is missing for each loader. A wildcard can put a query before the
 * end of the target, as in `./entry?raw.js`. Node then loads `./entry`, and only a bundler,
 * which drops the query first, can load a file by that rule.
 */
const isExact = (target: string, captured = "") => {
	const path = spellingsOf(target.replaceAll("*", () => captured)).at(-1) ?? "";

	return (
		!target.includes("*") ||
		!/[?#]/.test(captured) ||
		target.endsWith("*") ||
		/\.[^./]+$/.test(path)
	);
};

const pathsOf = (rule: Rule) => {
	const { captured, isLoose, value } = rule;

	return leavesOf(value).flatMap((target) =>
		spellingsOf(captured === undefined ? target : target.replaceAll("*", () => captured)).map(
			(path) => ({
				path,
				isLoose,
				// Without its query, a name that leads nowhere fails for a bundler too.
				isRequired: hasQuery(rule) || (isExact(target, captured) && !/[?#]/.test(path)),
			}),
		),
	);
};

/**
 * The files that a specifier can load through a package's `exports`, `main`, or `imports`,
 * relative to the package. It includes the targets of every condition and matching pattern.
 * A target is a URL, so it can have a query or a fragment.
 */
export const targetsOf = (manifest: ModuleMap, specifier: string) =>
	rulesOf(manifest, specifier).flatMap(pathsOf);

/**
 * The one rule that decides where a specifier leads. Node takes an exact key first, and then
 * the pattern with the longest start. A pattern has one wildcard, which cannot be empty.
 */
const selectedRuleOf = (manifest: ModuleMap, specifier: string) => {
	// Node rejects a private name with this ending.
	if (specifier.startsWith("#") && specifier.endsWith("/")) return undefined;

	let selected: Rule | undefined;

	for (const rule of rulesOf(manifest, specifier)) {
		const wildcards = rule.key.split("*").length - 1;

		if (
			rule.captured === undefined
				? rule.key.endsWith("/")
				: rule.captured === "" || wildcards > 1
		)
			continue;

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

/** Whether Node rejects a path in `exports` or `imports`. It must stay below the manifest. */
const isInvalidPath = (path: string) => {
	const [start, ...segments] = path.split(/[\\/]/);

	return (
		start !== "." ||
		segments.some((segment) =>
			spellingsOf(segment).some((spelling) => /^(?:\.{1,2}|node_modules)$/i.test(spelling)),
		)
	);
};

/** Whether a value has a target that can load. Only a type checker sets `types`. */
const canLoad = (value: unknown): boolean => {
	if (Array.isArray(value)) return value.some(canLoad);

	return Predicate.isObject(value)
		? Object.entries(value).some(
				([condition, entry]) => !/^types(?:@|$)/.test(condition) && canLoad(entry),
			)
		: typeof value === "string";
};

/**
 * Whether a manifest keeps a specifier from loading, at least for one condition. Node stops at
 * a condition that has `null`, an empty list, or a target that is not valid. Nothing loads by
 * an entry that has only `types`.
 */
export const isBlocked = (manifest: ModuleMap, specifier: string) => {
	const rule = selectedRuleOf(manifest, specifier);

	if (rule === undefined) return rulesOf(manifest, specifier).length > 0;

	const { captured = "", isLoose } = rule;
	const rejects = (value: unknown): boolean => {
		if (typeof value === "string")
			return (
				(!specifier.startsWith("#") || /^[./\\]/.test(value)) &&
				isInvalidPath(value.replaceAll("*", () => captured))
			);

		if (Array.isArray(value)) return value.length === 0 || value.some(rejects);

		return !Predicate.isObject(value) || Object.values(value).some(rejects);
	};

	return !isLoose && (rejects(rule.value) || !canLoad(rule.value));
};

/**
 * Whether the rule for a specifier with its query decides alone where it leads. Node takes no
 * other rule when the file is missing. A name in another package can depend on a rule there.
 */
export const mapsWhole = (manifest: ModuleMap, specifier: string) => {
	const rule = selectedRuleOf(manifest, specifier);

	if (rule === undefined || rule.isLoose) return false;

	const { captured, value } = rule;

	if (captured === undefined || hasQuery(rule) || isBlocked(manifest, specifier)) return true;

	return leavesOf(value).some(
		(target) =>
			isExact(target, captured) &&
			(!specifier.startsWith("#") ||
				isRelative(target) ||
				!target.includes("*") ||
				!/[?#]/.test(captured)),
	);
};

/** The conditions that a runtime or a bundler sets for the code that it runs. */
const runtimeConditions: ReadonlySet<string> = new Set([
	"browser",
	"bun",
	"default",
	"deno",
	"import",
	"module",
	"module-sync",
	"node",
	"node-addons",
	"production",
	"react-server",
	"require",
	"worker",
]);

/** The targets that need no condition other than those of a runtime. */
const runtimeLeavesOf = (value: unknown): ReadonlyArray<string> => {
	if (typeof value === "string") return [value];

	if (Array.isArray(value)) return value.flatMap(runtimeLeavesOf);

	return Predicate.isObject(value)
		? Object.entries(value).flatMap(([condition, entry]) =>
				runtimeConditions.has(condition) ? runtimeLeavesOf(entry) : [],
			)
		: [];
};

const moduleNameOf = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, "");

/** The names that a file can have below the directory of a build. */
const buildNamesOf = (path: string) => {
	const names = ReleaseSource.join(moduleNameOf(path)).split("/");
	const below = (names.length > 1 ? names.slice(1) : names).join("/");

	return below.endsWith("/index") ? [below, below.slice(0, -"/index".length)] : [below];
};

/**
 * The targets of a rule that are the source of another one, such as `src/a.ts` of
 * `dist/a.js`. A manifest gives a source under a condition that no runtime sets. Its path
 * below the first directory is that of the build, because many files can share a name.
 */
const sourcePairsOf = (value: unknown) => {
	const inRuntime = new Set(runtimeLeavesOf(value));
	const targets = leavesOf(value);

	return targets
		.filter(
			(source) =>
				!inRuntime.has(source) &&
				/\.[cm]?tsx?$/i.test(source) &&
				!isDeclarationFile(source),
		)
		.flatMap((source) =>
			targets
				.filter(
					(compiled) =>
						/\.[cm]?jsx?$/i.test(compiled) &&
						(/^\.\/.+\//.test(compiled) ||
							moduleNameOf(source) === moduleNameOf(compiled)) &&
						buildNamesOf(source).some((name) => buildNamesOf(compiled).includes(name)),
				)
				.map((compiled) => ({ source, compiled })),
		);
};

/** The targets that can stand for a compiled target when there is no build. */
export const sourcesFor = (manifest: ModuleMap, specifier: string, target: string) => {
	const selected = selectedRuleOf(manifest, specifier);

	if (selected === undefined) return [];

	const pathOf = (value: string) => pathsOf({ ...selected, value })[0]?.path;

	return sourcePairsOf(selected.value).flatMap(({ compiled, source }) =>
		pathOf(compiled) === target ? (pathOf(source) ?? []) : [],
	);
};

/** A compiled target and the declarations beside it, which describe it. */
export const withDeclarations = (target: string) => {
	const [, stem, format] = /^(.*)\.([cm]?)jsx?$/.exec(target) ?? [];

	return stem === undefined ? [target] : [target, `${stem}.d.${format ?? ""}ts`];
};

/**
 * The files that the compiler can read for a specifier. They are `proven` when only one file
 * can load and the others are the declarations beside it. With two files that can load, a
 * condition decides between them, and nothing shows that they do the same. That is also true
 * for a source and its build, for two formats, and for two names of another package. A
 * condition that blocks the specifier proves nothing either.
 */
export const entryFilesOf = (manifest: ModuleMap, specifier: string) => {
	const targets = selectedTargetsOf(manifest, specifier).flatMap(([first]) => first?.path ?? []);
	const [target, ...others] = new Set(targets.filter((path) => !isDeclarationFile(path)));
	// Another package can map two names that look like adjacent files to any of its files.
	const besides = (path: string) =>
		specifier.startsWith("#") && !isRelative(path) ? [path] : withDeclarations(path);
	const files = target === undefined ? [] : besides(target);

	return {
		files: targets.flatMap(besides),
		isProven:
			others.length === 0 &&
			targets.every((path) => files.includes(path)) &&
			!isBlocked(manifest, specifier),
	};
};

/** The entry that decides where a specifier leads, as text to compare later. */
export const ruleTextOf = (manifest: ModuleMap, specifier: string) => {
	const { isLoose, key, value } = selectedRuleOf(manifest, specifier) ?? {};

	return JSON.stringify([key, value, isLoose]);
};

/** Every specifier that a manifest maps, with a target. Both can hold the wildcard `*`. */
export const mappingsOf = ({ exports, imports, main, name }: ModuleMap) => {
	const entries: Array<readonly [specifier: string, value: unknown]> = Predicate.isObject(imports)
		? Object.entries(imports)
		: [];

	if (typeof name === "string") {
		if (exports === undefined || exports === null)
			entries.push([name, mainOf(main) ?? "index.js"]);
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

export const packageNameOf = (specifier: string) =>
	/^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? specifier;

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

/** The pattern in `paths` that the compiler uses: an exact one, or the one with the longest start. */
const selectedPatternOf = (patterns: ReadonlyArray<string>, specifier: string) => {
	if (patterns.includes(specifier)) return { pattern: specifier, captured: "" };

	let selected: { readonly pattern: string; readonly captured: string } | undefined;
	let longest = -1;

	for (const pattern of patterns) {
		const [start = "", end, ...rest] = pattern.split("*");

		if (
			end !== undefined &&
			rest.length === 0 &&
			start.length > longest &&
			specifier.length >= start.length + end.length &&
			specifier.startsWith(start) &&
			specifier.endsWith(end)
		) {
			longest = start.length;
			selected = {
				pattern,
				captured: specifier.slice(start.length, specifier.length - end.length),
			};
		}
	}

	return selected;
};

/** The code files that the compiler tries for a path, other than an entry of a manifest. */
const compiledFrom = (path: string) =>
	["ts", "tsx", "js", "jsx"]
		.flatMap((extension) => [`${path}.${extension}`, `${path}/index.${extension}`])
		.concat(path, path.replace(/\.([cm]?)js(x?)$/, ".$1ts$2"), path.replace(/\.js$/, ".tsx"));

/**
 * The targets that the selected pattern in the `paths` of a project gives a specifier, as
 * `readableOf` gives them. They start at the config that has the `paths`, which can be a base
 * of the project's own config. A target can also be absolute, as with `${configDir}`.
 */
export const pathTargetsOf = (
	{ configFileName, program }: Project,
	readableOf: (absolutePath: string) => string,
	specifier: string,
): ReadonlyArray<string> => {
	const options = program.getCompilerOptions();
	const paths = options.paths ?? {};
	const selected = selectedPatternOf(Object.keys(paths), specifier);
	const base =
		Predicate.hasProperty(options, "pathsBasePath") && typeof options.pathsBasePath === "string"
			? options.pathsBasePath
			: configFileName?.replace(/\/[^/]*$/, "");

	if (base === undefined || selected === undefined) return [];

	return (paths[selected.pattern] ?? []).map((target) =>
		readableOf(
			ReleaseSource.join(
				base,
				target.replace("*", () => selected.captured),
			),
		),
	);
};

/** The files and the directory that the compiler can read for a target of `paths`. */
export const readableFrom = (target: string) => {
	const [, stem = target, format = "", extension = ""] =
		/^(.*)\.([cm]?)([jt]sx?|[^./]+)$/.exec(target) ?? [];

	return [
		...new Set([
			...compiledFrom(target),
			`${target}.d.ts`,
			`${target}/index.d.ts`,
			`${stem}.d.${format}ts`,
			`${stem}.d.${format}${extension}.ts`,
		]),
	];
};

/**
 * Whether the `paths` of a project give a file that a specifier resolves to. The compiler also
 * resolves names by a manifest when its pattern leads nowhere, so the file must be where that
 * pattern puts it. A declaration file does not show what loads.
 */
export const resolvesByPaths = (
	project: Project,
	readableOf: (absolutePath: string) => string,
	specifier: string,
	resolved: ReadonlyArray<string>,
) =>
	!isRelative(specifier) &&
	pathTargetsOf(project, readableOf, specifier).some((target) =>
		compiledFrom(target).some((file) => !isDeclarationFile(file) && resolved.includes(file)),
	);

/** Whether a specifier looks like an alias from `paths` or a package's `imports`. */
export const isAliasLike = (project: Project, specifier: string) =>
	hasAliasPrefix(specifier) || matchesPaths(project, specifier);
