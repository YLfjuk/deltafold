import { Array as Arr, Effect, Order, Schema } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import type { Evidence } from "./evidence.ts";
import { changedFiles, SourceChanged } from "./evidence.ts";
import { findImporters } from "./importers.ts";
import { isDeclarationFile, makeReader, openSources } from "./reader.ts";

/**
 * The sorted paths that no longer match the evidence: files that were added, removed, or
 * changed, and modules that started or stopped importing a pending file. An unreadable file
 * counts as changed.
 *
 * It opens a new compiler snapshot when files match and there are pending files. If the
 * compiler fails, the evidence is unconfirmed, so do not write or remove anything.
 */
export const changedPaths = (workspace: TypeScript.Workspace, evidence: Evidence) =>
	Effect.gen(function* () {
		const changed = yield* changedFiles(workspace, evidence);

		if (changed.length > 0 || evidence.importers.size === 0) return changed;

		const files = new Map(evidence.files);
		const opened = evidence.matches.flatMap(({ paths }) =>
			paths.flatMap((path) => {
				const text = files.get(path);

				return text === undefined || isDeclarationFile(path) ? [] : [[path, text] as const];
			}),
		);
		const { snapshot } = yield* openSources(workspace, new Map(opened));
		const current = yield* findImporters(
			workspace,
			makeReader(workspace, files),
			snapshot.getProjects(),
			[...evidence.importers.keys()],
		);
		const differences = new Set<string>();

		for (const [path, before] of evidence.importers) {
			const after = current.get(path) ?? [];

			for (const importer of [
				...Arr.difference(after, before),
				...Arr.difference(before, after),
			])
				differences.add(importer);
		}

		return Arr.sort(differences, Order.String);
	}).pipe(
		Effect.scoped,
		// The compiler read a file that changed after the comparison above.
		Effect.catchIf(Schema.is(SourceChanged), ({ paths }) => Effect.succeed(paths)),
	);
