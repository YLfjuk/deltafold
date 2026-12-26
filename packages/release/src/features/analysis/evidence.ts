import { Array as Arr, Effect, Order, Schema } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import type { References } from "./contract.ts";

/** A file that an import leads to. */
export type Target = {
	readonly specifier: string;
	/** Root-relative, or absolute outside the workspace. */
	readonly target: string;
	/** For a manifest, the entry that applies to the specifier, with its conditions in order. */
	readonly rule?: string;
};

/** What an analysis read, by root-relative path. */
export type Evidence = {
	/** Exact file texts, with any byte order mark. */
	readonly files: ReadonlyMap<string, string>;
	/** Every match of the patterns, so a file added or removed later shows as a difference. */
	readonly matches: ReadonlyArray<{
		readonly patterns: ReadonlyArray<string>;
		readonly paths: ReadonlyArray<string>;
	}>;
	/** What leads to each removable file, with an entry for every file. */
	readonly references: ReadonlyMap<string, References>;
	/** The path that kept analysis from searching the whole workspace for references. */
	readonly unread: string | undefined;
	/** Where the imports of each module in `files` lead. */
	readonly targets: ReadonlyMap<
		string,
		{
			/** Whether a project of the compiler includes the module. */
			readonly isCompiled: boolean;
			readonly targets: ReadonlyArray<Target>;
		}
	>;
	/** The pending files and drafts, which a release can remove. */
	readonly removable: ReadonlyArray<string>;
};

/** Files changed while analysis read them. */
export class SourceChanged extends Schema.TaggedError<
	SourceChanged,
	{ readonly brand: unique symbol }
>()("@deltafold/release/SourceChanged", { paths: Schema.Array(Schema.String) }) {
	override get message() {
		return `Files changed during analysis: ${this.paths.join(", ")}`;
	}
}

/** The files that differ from the evidence, which does not cover new references or targets. */
export const changedFiles = (
	workspace: TypeScript.Workspace,
	evidence: Pick<Evidence, "files" | "matches">,
): Effect.Effect<ReadonlyArray<string>, TypeScript.ReadFailed> =>
	Effect.gen(function* () {
		const changed = new Set<string>();

		for (const { patterns, paths } of evidence.matches) {
			const matched = yield* workspace.match(patterns);

			for (const path of Arr.difference(matched, paths)) changed.add(path);

			for (const path of Arr.difference(paths, matched)) changed.add(path);
		}

		for (const [path, text] of evidence.files) {
			const current = yield* workspace
				.read(path)
				.pipe(Effect.orElseSucceed((): string | undefined => undefined));

			if (current !== text) changed.add(path);
		}

		return Arr.sort(changed, Order.String);
	});
