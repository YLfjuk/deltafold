import { Array as Arr, Effect, Order, Schema } from "effect";

import { TypeScript } from "@deltafold/typescript";
import { analyze } from "./analyze.ts";
import type { Evidence, Target } from "./evidence.ts";
import { changedFiles, SourceChanged } from "./evidence.ts";

const without = (targets: ReadonlyArray<Target>, others: ReadonlyArray<Target>) =>
	targets.filter(
		({ rule, specifier, target }) =>
			!others.some(
				(other) =>
					other.specifier === specifier && other.target === target && other.rule === rule,
			),
	);

/** The keys that only one of two maps has. */
const unshared = (before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>) => [
	...[...before.keys()].filter((key) => !after.has(key)),
	...[...after.keys()].filter((key) => !before.has(key)),
];

/** Everything that an analysis found about each file, as text to compare. */
const outcomesOf = ({
	changes,
	drafts,
	indexes,
	issues,
	pending,
	uncertain,
}: Evidence["result"]) => {
	const found = new Map<string, Array<unknown>>();
	const add = (path: string, outcome: unknown) =>
		found.set(path, [...(found.get(path) ?? []), outcome]);

	for (const entry of [...changes, ...issues]) add(entry.location.path, entry);

	for (const entry of [...pending, ...drafts, ...indexes]) add(entry.path, entry);

	for (const path of uncertain) add(path, "uncertain");

	return new Map(Array.from(found, ([path, outcomes]) => [path, JSON.stringify(outcomes)]));
};

/** The paths whose exact input differs between two analyses that both read them. */
const changedInputs = (before: Evidence, after: Evidence) => {
	const changed = new Set<string>();

	for (const [index, { paths }] of before.matches.entries()) {
		const matched = after.matches[index]?.paths ?? [];

		for (const path of [...Arr.difference(matched, paths), ...Arr.difference(paths, matched)])
			changed.add(path);
	}

	for (const [path, text] of after.files)
		if (before.files.has(path) && before.files.get(path) !== text) changed.add(path);

	for (const [path, rules] of after.mappings) {
		const known = before.mappings.get(path);

		for (const [specifier, rule] of rules)
			if (known?.has(specifier) === true && known.get(specifier) !== rule) changed.add(path);
	}

	return changed;
};

/** The files that lead to a removable file, or from an import, in only one of two analyses. */
const changedLinks = (before: Evidence, after: Evidence) => {
	const changed = new Set<string>();

	if (after.unread !== before.unread)
		for (const path of [after.unread, before.unread]) if (path !== undefined) changed.add(path);

	for (const [path, known] of before.references)
		for (const kind of ["importers", "mentions"] as const) {
			const current = after.references.get(path)?.[kind] ?? [];

			for (const from of [
				...Arr.difference(current, known[kind]),
				...Arr.difference(known[kind], current),
			])
				changed.add(from);
		}

	for (const [path, { isCompiled, targets }] of before.targets) {
		const current = after.targets.get(path);

		// No project loads the module now, so the text shows fewer targets than the compiler.
		if (current === undefined || (isCompiled && !current.isCompiled)) continue;

		const added = without(current.targets, targets);

		for (const { target } of added.length > 0 ? added : without(targets, current.targets))
			// A file outside the workspace is not evidence, so name the module that uses it.
			changed.add(/^(?:\/|[A-Za-z]:)/.test(target) ? path : target);
	}

	return changed;
};

/** The files with another result. */
const changedResults = (before: Evidence, after: Evidence) => {
	const [known, current] = [before.result, after.result].map(outcomesOf);

	return new Set(
		[...(known?.keys() ?? []), ...(current?.keys() ?? [])].filter(
			(path) => known?.get(path) !== current?.get(path),
		),
	);
};

/** The files and manifests that only one analysis used, or that only one had in a project. */
const changedUse = (before: Evidence, after: Evidence) =>
	new Set([
		...unshared(before.files, after.files),
		...[...before.mappings.keys(), ...after.mappings.keys()].filter(
			(path) =>
				unshared(
					before.mappings.get(path) ?? new Map(),
					after.mappings.get(path) ?? new Map(),
				).length > 0,
		),
		...Array.from(before.targets).flatMap(([path, { isCompiled }]) =>
			isCompiled === after.targets.get(path)?.isCompiled ? [] : path,
		),
	]);

/**
 * The sorted paths that no longer match the evidence: files that were added, removed, or
 * changed, files that started or stopped leading to a pending file or a draft, and files to which an
 * import now leads instead. An unreadable file counts as changed.
 *
 * When every file matches, it runs the whole analysis again on a new compiler snapshot. A
 * different result makes the evidence stale too. If nothing shows the cause, the paths are the
 * files with another result. If the analysis fails, the evidence is unconfirmed, so do not
 * write or remove anything.
 */
export const changedPaths = (workspace: TypeScript.Workspace, evidence: Evidence) =>
	Effect.gen(function* () {
		const changed = yield* changedFiles(workspace, evidence);

		if (changed.length > 0 || evidence.targets.size === 0) return changed;

		const { evidence: current } = yield* analyze({ packages: evidence.packages }).pipe(
			Effect.provideService(TypeScript.Workspace, workspace),
		);

		// The first comparison with a difference names the paths that explain it best. The input
		// comes first, because a file can change after the quick check and before this analysis.
		for (const compare of [changedInputs, changedLinks, changedResults, changedUse]) {
			const paths = compare(evidence, current);

			if (paths.size > 0) return Arr.sort(paths, Order.String);
		}

		return [];
	}).pipe(
		// A file changed while the analysis ran.
		Effect.catchIf(Schema.is(SourceChanged), ({ paths }) => Effect.succeed(paths)),
	);
