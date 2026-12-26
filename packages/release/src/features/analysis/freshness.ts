import { Array as Arr, Effect, Order, Schema } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import type { Evidence, Target } from "./evidence.ts";
import { changedFiles, SourceChanged } from "./evidence.ts";
import { makeGraph } from "./graph.ts";
import { makeReader, openSources } from "./reader.ts";
import { openRuntimeFiles } from "./runtime-files.ts";
import { isDeclarationFile } from "./syntax.ts";

const without = (targets: ReadonlyArray<Target>, others: ReadonlyArray<Target>) =>
	targets.filter(
		({ rule, specifier, target }) =>
			!others.some(
				(other) =>
					other.specifier === specifier && other.target === target && other.rule === rule,
			),
	);

/**
 * The sorted paths that no longer match the evidence: files that were added, removed, or
 * changed, files that started or stopped leading to a pending file or a draft, and files to which an
 * import now leads instead. An unreadable file counts as changed.
 *
 * It opens a new compiler snapshot when files match and analysis read a release file. If the
 * compiler fails, the evidence is unconfirmed, so do not write or remove anything.
 */
export const changedPaths = (workspace: TypeScript.Workspace, evidence: Evidence) =>
	Effect.gen(function* () {
		const changed = yield* changedFiles(workspace, evidence);

		if (changed.length > 0 || evidence.targets.size === 0) return changed;

		const files = new Map(evidence.files);
		const opened = evidence.matches.flatMap(({ paths }) =>
			paths.flatMap((path) => {
				const text = files.get(path);

				return text === undefined || isDeclarationFile(path) ? [] : [[path, text] as const];
			}),
		);
		const { snapshot } = yield* openSources(workspace, new Map(opened));
		const projects = snapshot.getProjects();
		const runtime = yield* openRuntimeFiles(workspace, projects, evidence.removable);
		const graph = yield* makeGraph(
			workspace,
			makeReader(workspace, files, runtime),
			runtime,
			projects,
			evidence.removable,
		);
		const references = yield* graph.references;
		const targets = yield* graph.targetsOf(evidence.targets.keys());
		const unread = graph.unread()?.path;
		const differences = new Set<string>();

		if (unread !== evidence.unread)
			for (const path of [unread, evidence.unread])
				if (path !== undefined) differences.add(path);

		for (const [path, before] of evidence.references) {
			const after = references.get(path);

			for (const kind of ["importers", "mentions"] as const) {
				const current = after?.[kind] ?? [];

				for (const from of [
					...Arr.difference(current, before[kind]),
					...Arr.difference(before[kind], current),
				])
					differences.add(from);
			}
		}

		const dropped: Array<string> = [];

		for (const [path, before] of evidence.targets) {
			const after = targets.get(path);

			// No project loads the module now, because something that led to it changed.
			if (after === undefined || (before.isCompiled && !after.isCompiled)) {
				dropped.push(path);
				continue;
			}

			const added = without(after.targets, before.targets);

			for (const { target } of added.length > 0
				? added
				: without(before.targets, after.targets)) {
				// A file outside the workspace is not evidence, so name the module that uses it.
				differences.add(/^(?:\/|[A-Za-z]:)/.test(target) ? path : target);
			}
		}

		return Arr.sort(differences.size > 0 ? differences : dropped, Order.String);
	}).pipe(
		Effect.scoped,
		// The compiler read a file that changed after the comparison above.
		Effect.catchIf(Schema.is(SourceChanged), ({ paths }) => Effect.succeed(paths)),
	);
