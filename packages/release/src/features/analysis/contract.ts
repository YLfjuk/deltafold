import type { Evidence } from "./evidence.ts";

/** Both fields start at 1. A column counts UTF-16 code units and skips a byte order mark. */
type Position = { readonly line: number; readonly column: number };

export type Location = {
	/** Root-relative and `/`-separated. */
	readonly path: string;
	/** `end` is exclusive. */
	readonly span?: { readonly start: Position; readonly end: Position };
};

export type SourceReason =
	| "SyntaxError"
	| "UnsupportedStatement"
	| "UnsupportedChange"
	| "DynamicChangeId"
	| "LocalBinding"
	| "UnresolvedBinding"
	| "UnsupportedImport"
	| "ConsumedImport"
	| "ModuleRelative"
	| "DuplicateChange"
	| "DuplicateAssignment"
	| "MissingDraft"
	| "MultipleDrafts"
	| "UnsupportedDraft"
	| "UnknownPackage"
	| "UnregisteredPackage"
	| "UnsupportedIndex"
	| "MissingRelease"
	| "UnreadWorkspace"
	| "UnlistedRelease"
	| "DuplicateRelease";

export type SourceIssue = {
	readonly reason: SourceReason;
	readonly message: string;
	/** Change ids, package names, or paths the issue is about. */
	readonly subjects: ReadonlyArray<string>;
	readonly location: Location;
	readonly related?: ReadonlyArray<{ readonly location: Location; readonly message: string }>;
};

/** An import that a copied declaration needs. */
export type Import = {
	/**
	 * As written. Only a relative specifier changes when the declaration moves. Any other one
	 * must still resolve from the new location.
	 */
	readonly specifier: string;
	/** `path` is set for a module of the workspace, including one imported by package name. */
	readonly target: {
		readonly kind: "history" | "module" | "package";
		readonly path: string | undefined;
	};
	/** The source of the import attributes, such as `with { type: "json" }`. */
	readonly attributes: string | undefined;
	readonly names: ReadonlyArray<{
		/** `"default"` for a default import and `"*"` for a namespace import. */
		readonly imported: string;
		readonly local: string;
		readonly typeOnly: boolean;
	}>;
};

/** A declaration to copy into the version module of each package that releases the change. */
export type Copied = {
	readonly kind: "pending" | "draft";
	readonly path: string;
	/** `undefined` for a change written inside a draft's `changes` array. */
	readonly name: string | undefined;
	readonly exported: boolean;
	/**
	 * The exact source. It is a whole statement with its leading comments when `name` is set,
	 * and an expression otherwise.
	 */
	readonly text: string;
	readonly imports: ReadonlyArray<Import>;
	/** Global names the declaration uses. A module that receives it must not bind them. */
	readonly globals: ReadonlyArray<string>;
};

/** A change that stays where it is, so a version module imports it. */
type Referenced = {
	readonly kind: "history" | "module";
	readonly path: string;
	readonly exportName: string;
};

export type Change = {
	/** Unique within one analysis. */
	readonly key: string;
	/** The literal passed to the factory. */
	readonly id: string;
	/**
	 * `"verified"` when the factory comes from `Change.make`, `Change.define`, or their
	 * `ReleaseChange` counterparts. Any other factory could return a change with another id.
	 */
	readonly identity: "verified" | "unverified";
	readonly location: Location;
	readonly source: Copied | Referenced;
};

export type Assignment = {
	readonly package: string;
	/** A key in `Analysis.changes`. */
	readonly change: string;
	readonly location: Location;
};

/** The files that lead to a pending file or a draft. A file is in only one of the lists. */
export type References = {
	/** Modules whose `import`, `export`, or `require` leads to the file. */
	readonly importers: ReadonlyArray<string>;
	/**
	 * Modules and manifests with a string that could lead to the file. A loader could use the
	 * string, so the file must stay.
	 */
	readonly mentions: ReadonlyArray<string>;
};

export type DraftContent = {
	readonly path: string;
	/** The constant's name, or `"default"` for `export default ReleaseDraft.make(…)`. */
	readonly name: string;
	/** Selected packages, including those without changes. */
	readonly packages: ReadonlyArray<string>;
	readonly assignments: ReadonlyArray<Assignment>;
};

/** A release must not remove a draft with references, because that could break them. */
type Draft = DraftContent & References;

export type PendingFile = References & {
	readonly path: string;
	/** Keys in `Analysis.changes`. */
	readonly changes: ReadonlyArray<string>;
	/** Whether analysis understood every statement in the file. */
	readonly complete: boolean;
};

export type VersionIndex = {
	readonly package: string;
	readonly path: string;
	/**
	 * Whether the file starts with the generated header. The header does not show that nobody
	 * edited the file, so compare the whole text before replacing it.
	 */
	readonly generated: boolean;
	/** Whether the index exports `releases` beside `versions`. */
	readonly annotated: boolean;
	readonly versions: ReadonlyArray<{
		readonly id: string;
		readonly path: string;
		readonly exportName: string;
		readonly release: { readonly path: string; readonly exportName: string } | undefined;
	}>;
};

export type Analysis = {
	readonly changes: ReadonlyArray<Change>;
	readonly pending: ReadonlyArray<PendingFile>;
	/** Only drafts that analysis read in full. The paths of the others are in `uncertain`. */
	readonly drafts: ReadonlyArray<Draft>;
	/** Only indexes without issues. */
	readonly indexes: ReadonlyArray<VersionIndex>;
	readonly issues: ReadonlyArray<SourceIssue>;
	/**
	 * Drafts, version modules, and managed indexes that analysis could not read in full or
	 * rejected, and a path that kept it from searching the workspace for references. No pending file is consumable while this list has entries.
	 */
	readonly uncertain: ReadonlyArray<string>;
	readonly evidence: Evidence;
};
