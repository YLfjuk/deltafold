import { Array as Arr, Effect, Order, Predicate, Schema } from "effect";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { RegisteredPackage } from "./areas.ts";
import type { Analysis, References } from "./contract.ts";
import { entryFilesOf, packageNameOf, readModuleMap, ruleTextOf } from "./module-map.ts";
import { withoutByteOrderMark } from "./syntax.ts";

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
	/**
	 * The manifest entries that map the imports behind an id or a factory, by the path of the
	 * manifest and by specifier. An entry is `undefined` where a manifest would count but does
	 * not exist. An installed manifest is not among `files`.
	 */
	readonly mappings: ReadonlyMap<string, ReadonlyMap<string, string | undefined>>;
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
	/** The packages of the analysis, so that the same one can run again. */
	readonly packages: ReadonlyArray<RegisteredPackage>;
	/** What the analysis found, to compare with what it finds later. */
	readonly result: Omit<Analysis, "evidence">;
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

/**
 * The files that `require` takes before a package without `exports` in `node_modules`, such as
 * `names.js` beside the directory `names`.
 */
export const besidesOf = (workspace: TypeScript.Workspace, directory: string, specifier: string) =>
	`/${directory}`.endsWith(`/node_modules/${specifier}`)
		? Effect.filter(
				[".js", ".json", ".node"].map((extension) => `${directory}${extension}`),
				(file) => Effect.isSuccess(workspace.realPath(file)),
			)
		: Effect.succeed([]);

/**
 * Reads the entry of a manifest for a specifier, with the real path of each file that it
 * names. A link can put a directory, a manifest, or one file of a package elsewhere. It gives
 * `undefined` when there is no such package. A directory without a manifest has no entry, and
 * neither has a file in its place.
 */
export const readMapping = (workspace: TypeScript.Workspace, path: string, specifier: string) =>
	Effect.gen(function* () {
		const text = yield* workspace.read(path).pipe(Effect.orElseSucceed(() => undefined));
		const manifest = text === undefined ? undefined : readModuleMap(withoutByteOrderMark(text));
		const directory = ReleaseSource.dirname(path);
		const besides = Predicate.isNotNullish(manifest?.exports)
			? []
			: yield* besidesOf(workspace, directory, specifier);

		if (manifest === undefined)
			return besides.length > 0 || (yield* Effect.isSuccess(workspace.realPath(directory)))
				? { name: undefined, entry: undefined, targets: [], isProven: false, rule: "" }
				: undefined;

		// A dependency can have another name than its package.
		const named = { ...manifest, name: packageNameOf(specifier) };
		const { files, isProven } = entryFilesOf(named, specifier);
		const targets = yield* Effect.forEach(files, (file) =>
			workspace.realPath(`${directory}/${file}`).pipe(Effect.orElseSucceed(() => undefined)),
		);

		return {
			name: manifest.name,
			entry: files[0],
			targets,
			isProven: isProven && besides.length === 0,
			rule: JSON.stringify([
				manifest.name,
				ruleTextOf(named, specifier),
				targets,
				...besides,
			]),
		};
	});

/** The files that differ from the evidence, which does not cover new references or targets. */
export const changedFiles = (
	workspace: TypeScript.Workspace,
	evidence: Pick<Evidence, "files" | "mappings" | "matches">,
): Effect.Effect<ReadonlyArray<string>, TypeScript.ReadFailed> =>
	Effect.gen(function* () {
		const changed = new Set<string>();

		for (const { patterns, paths } of evidence.matches) {
			const matched = yield* workspace.match(patterns, { complete: true });

			for (const path of Arr.difference(matched, paths)) changed.add(path);

			for (const path of Arr.difference(paths, matched)) changed.add(path);
		}

		for (const [path, text] of evidence.files) {
			const current = yield* workspace
				.read(path)
				.pipe(Effect.orElseSucceed((): string | undefined => undefined));

			if (current !== text) changed.add(path);
		}

		for (const [path, rules] of evidence.mappings)
			for (const [specifier, rule] of rules)
				if ((yield* readMapping(workspace, path, specifier))?.rule !== rule)
					changed.add(path);

		return Arr.sort(changed, Order.String);
	});
