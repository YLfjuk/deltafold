import { Order, Schema } from "effect";

type Severity = "error" | "warning" | "info";

/** 1-based line and UTF-16 column, matching `deltafold/diagnostic`. */
export type Position = {
	readonly line: number;
	readonly column: number;
};

/** `end` is exclusive. */
export type Span = {
	readonly start: Position;
	readonly end: Position;
};

/** UTF-16 offsets into BOM-free source text, for relocation. */
export type Range = {
	readonly pos: number;
	readonly end: number;
};

export type Location = {
	readonly path: string;
	readonly span?: Span;
};

type RelatedLocation = {
	readonly location: Location;
	readonly message: string;
};

type DiagnosticReason =
	| "SyntaxError"
	| "MissingFile"
	| "OutsideWorkspace"
	| "UnsupportedSyntax"
	| "AmbiguousDraft"
	| "UnsafeRelocation"
	| "DuplicateChangeId"
	| "DuplicatePackageAssignment"
	| "DuplicateChangeAssignment"
	| "UnmanagedPendingImport"
	| "UnknownPackageBinding"
	| "InvalidVersionIndex"
	| "InvalidVersionModule"
	| "NonDraftPendingReference";

export type Diagnostic = {
	readonly severity: Severity;
	readonly reason: DiagnosticReason;
	readonly message: string;
	readonly subjects?: ReadonlyArray<string>;
	readonly location?: Location;
	readonly related?: ReadonlyArray<RelatedLocation>;
	readonly hints?: ReadonlyArray<string>;
};

const severityRank = { error: 0, warning: 1, info: 2 } as const satisfies Record<Severity, number>;

const spanKey = ({ start, end }: Span) => [start.line, start.column, end.line, end.column];

export const orderDiagnostics: Order.Order<Diagnostic> = Order.combineAll([
	Order.mapInput(Order.Array(Order.String), ({ location }: Diagnostic) =>
		location === undefined ? [] : [location.path],
	),
	Order.mapInput(Order.Array(Order.Number), ({ location }: Diagnostic) =>
		location?.span === undefined ? [] : spanKey(location.span),
	),
	Order.mapInput(Order.Number, ({ severity }: Diagnostic) => severityRank[severity]),
	Order.mapInput(Order.String, ({ reason }: Diagnostic) => reason),
	Order.mapInput(Order.Array(Order.String), ({ subjects }: Diagnostic) => subjects ?? []),
	Order.mapInput(Order.String, ({ message }: Diagnostic) => message),
]);

export class ChangedDuringAnalysis extends Schema.TaggedError<
	ChangedDuringAnalysis,
	{ readonly brand: unique symbol }
>()("@deltafold/release/ChangedDuringAnalysis", {
	path: Schema.String,
}) {
	override get message() {
		return `${this.path} changed while release source analysis was reading it`;
	}
}

export type ImportTarget =
	| {
			readonly kind: "relative";
			readonly specifier: string;
			readonly resolvedPath: string;
	  }
	| {
			readonly kind: "package";
			readonly specifier: string;
	  }
	| {
			readonly kind: "outside-workspace";
			readonly specifier: string;
	  };

export type ImportBinding = {
	readonly localName: string;
	readonly importedName: string;
	readonly kind: "named" | "default" | "namespace";
	readonly isTypeOnly: boolean;
	readonly span: Span;
	readonly range: Range;
};

export type ImportEntry = {
	readonly text: string;
	readonly specifier: string;
	readonly target: ImportTarget;
	readonly isTypeOnly: boolean;
	readonly isSideEffect: boolean;
	readonly bindings: ReadonlyArray<ImportBinding>;
	readonly span: Span;
	readonly range: Range;
	readonly specifierSpan: Span;
	readonly specifierRange: Range;
};

type FactoryOrigin =
	| {
			readonly kind: "core";
			readonly module: string;
			readonly exportName: string;
	  }
	| {
			readonly kind: "defined";
			readonly path: string;
			readonly exportName: string;
			readonly member?: "change" | "release";
	  }
	| {
			readonly kind: "imported";
			readonly target: ImportTarget;
			readonly importedName: string;
			readonly member?: "change" | "release";
	  }
	| {
			readonly kind: "local";
			readonly localName: string;
			readonly member?: "change" | "release";
	  };

export type FactoryReference = {
	readonly kind: "change" | "release";
	readonly expression: string;
	readonly localName: string;
	readonly origin: FactoryOrigin;
	readonly span: Span;
	readonly range: Range;
};

export type ChangeDeclaration = {
	readonly id: string;
	readonly exportName?: string;
	readonly localName?: string;
	readonly factory: FactoryReference;
	readonly text: string;
	readonly expressionText: string;
	readonly span: Span;
	readonly range: Range;
	readonly idSpan: Span;
	readonly referencedImports: ReadonlyArray<ImportEntry>;
	readonly relocatable: boolean;
};

export type PendingFile = {
	readonly path: string;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly changes: ReadonlyArray<ChangeDeclaration>;
	readonly valid: boolean;
	readonly uncertain: boolean;
};

export type DefinitionExport = {
	readonly exportName: string;
	readonly kind: "change" | "release" | "definitions";
	readonly span: Span;
	readonly range: Range;
};

export type DefinitionModule = {
	readonly path: string;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly exports: ReadonlyArray<DefinitionExport>;
	readonly valid: boolean;
};

export type BindingReference = {
	readonly localName: string;
	readonly importedName?: string;
	readonly target?: ImportTarget;
	readonly span: Span;
	readonly range: Range;
};

export type DraftChangeReference =
	| {
			readonly kind: "standalone";
			readonly changeId: string;
			readonly sourcePath: string;
			readonly exportName: string;
			readonly localName: string;
			readonly span: Span;
			readonly range: Range;
	  }
	| {
			readonly kind: "inline";
			readonly change: ChangeDeclaration;
	  }
	| {
			readonly kind: "unmanaged-import";
			readonly localName: string;
			readonly importedName: string;
			readonly target: ImportTarget;
			readonly span: Span;
			readonly range: Range;
	  }
	| {
			readonly kind: "unresolved";
			readonly expression: string;
			readonly span: Span;
			readonly range: Range;
	  };

export type DraftPackageSelection = {
	readonly packageName?: string;
	readonly binding: BindingReference;
	readonly bare: boolean;
	readonly previous?: string;
	readonly version?: string;
	readonly changes: ReadonlyArray<DraftChangeReference>;
	readonly span: Span;
	readonly range: Range;
};

export type DraftExport = {
	readonly exportName: string;
	readonly localName?: string;
	readonly groupBinding: BindingReference;
	readonly packages: ReadonlyArray<DraftPackageSelection>;
	readonly span: Span;
	readonly range: Range;
	readonly valid: boolean;
};

export type DraftFile = {
	readonly path: string;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly drafts: ReadonlyArray<DraftExport>;
	readonly valid: boolean;
	readonly uncertain: boolean;
};

export type VersionEntry = {
	readonly exportName: string;
	readonly localName?: string;
	readonly id: string;
	readonly previous?: BindingReference;
	readonly changes: ReadonlyArray<DraftChangeReference>;
	readonly text: string;
	readonly span: Span;
	readonly range: Range;
};

export type ReleaseEntry = {
	readonly exportName: string;
	readonly localName?: string;
	readonly factory: FactoryReference;
	readonly versionBinding: string;
	readonly metadataText: string;
	readonly text: string;
	readonly span: Span;
	readonly range: Range;
};

export type VersionModule = {
	readonly path: string;
	readonly imports: ReadonlyArray<ImportEntry>;
	readonly version?: VersionEntry;
	readonly release?: ReleaseEntry;
	readonly valid: boolean;
};

export type ManagedIndexEntry = {
	readonly localName: string;
	readonly exportName: string;
	readonly modulePath: string;
	readonly specifier: string;
	readonly span: Span;
	readonly range: Range;
};

export type ManagedIndex = {
	readonly path: string;
	readonly exists: boolean;
	readonly versions: ReadonlyArray<ManagedIndexEntry>;
	readonly releases: ReadonlyArray<ManagedIndexEntry>;
	readonly valid: boolean;
};

export type PackageRegistration = {
	readonly path: string;
	readonly exportName: string;
	readonly packageName?: string;
	readonly span: Span;
	readonly range: Range;
};

export type PackageHistory = {
	readonly name: string;
	readonly versionsDir: string;
	readonly modulePath?: string;
	readonly registration?: PackageRegistration;
	readonly index?: ManagedIndex;
	readonly versions: ReadonlyArray<VersionModule>;
};

export type ChangeReferenceSite = {
	readonly draftPath: string;
	readonly draftExport: string;
	readonly packageName?: string;
	readonly packageBinding: string;
	readonly consumed: boolean;
	readonly span: Span;
};

export type ChangeUsage = {
	readonly changeId: string;
	readonly sourcePath: string;
	readonly exportName: string;
	readonly references: ReadonlyArray<ChangeReferenceSite>;
};

export type KeepReason =
	| "unconsumed-changes"
	| "referenced-by-remaining-draft"
	| "referenced-by-retained-pending"
	| "uncertain-pending-file"
	| "uncertain-draft"
	| "duplicate-change-id"
	| "unsafe-relocation"
	| "no-changes";

export type RemovalProposal =
	| {
			readonly path: string;
			readonly action: "remove";
			readonly changeIds: ReadonlyArray<string>;
	  }
	| {
			readonly path: string;
			readonly action: "keep";
			readonly reasons: ReadonlyArray<KeepReason>;
			readonly unconsumedChangeIds: ReadonlyArray<string>;
			readonly remainingDrafts: ReadonlyArray<string>;
	  };

export type FreshnessSnapshot = {
	readonly reads: ReadonlyMap<string, string>;
	readonly globs: ReadonlyArray<{
		readonly patterns: ReadonlyArray<string>;
		readonly matched: ReadonlyArray<string>;
	}>;
};

export type PackageConfig = {
	readonly name: string;
	readonly versionsDir: string;
	readonly index?: boolean;
	readonly versions?: ReadonlyArray<string>;
	readonly module?: string;
	readonly exportName?: string;
};

export type TargetDraft =
	| string
	| {
			readonly path: string;
			readonly exportName: string;
	  };

export type AnalyzeOptions = {
	readonly drafts?: ReadonlyArray<string>;
	readonly consumingDrafts?: ReadonlyArray<TargetDraft>;
	readonly packages?: ReadonlyArray<PackageConfig>;
	readonly definitions?: ReadonlyArray<string>;
};

export type AnalysisResult = {
	readonly pendingFiles: ReadonlyArray<PendingFile>;
	readonly draftFiles: ReadonlyArray<DraftFile>;
	readonly definitions: ReadonlyArray<DefinitionModule>;
	readonly packages: ReadonlyArray<PackageHistory>;
	readonly usages: ReadonlyArray<ChangeUsage>;
	readonly removals: ReadonlyArray<RemovalProposal>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
	readonly snapshot: FreshnessSnapshot;
};
