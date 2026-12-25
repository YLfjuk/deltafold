import { Schema } from "effect";

import { Diagnostic } from "deltafold/diagnostic";

/** @since @next */
export const Reason = Schema.Literals([
	"GroupId",
	"DuplicatePackage",
	"OutsideGroup",
	"MissingMember",
	"UnknownPrevious",
	"PreviousRequired",
	"NoPrevious",
	"InvalidVersion",
	"InvalidBump",
	"InvalidPre",
	"InvalidInput",
	"InvalidStrategyResult",
	"StrategyRefused",
	"NotAStrategy",
	"InvalidPolicyResult",
	"RequirementConflict",
	"NonConvergent",
	"UnsupportedRange",
	"StaleRequirement",
	"StaleSource",
	"MissingSelection",
	"BaselineMismatch",
	"Downgrade",
	"ExistingVersion",
	"PrereleaseTarget",
	"NoIntent",
	"PrereleaseContext",
	"NotPrerelease",
	"MissingSource",
	"UnplannedPending",
	"UnsupportedRelocation",
	"NameCollision",
	"MissingPreviousSource",
	"VersionFileExists",
	"VersionFileName",
	"InvalidVersionIndex",
	"SharedVersionsDirectory",
	"ManifestMismatch",
	"OutsideWorkspace",
	"ReplacementConflict",
]);

/**
 * Why planning or preparation refused a release.
 *
 * @since 0.0.1
 */
export type Reason = typeof Reason.Type;

/** @since @next */
export const Issue = Schema.Struct({
	reason: Reason,
	message: Schema.String,
	/** Package names, version ids, change ids, or paths the issue is about. */
	subjects: Schema.Array(Schema.String),
});

/** @since 0.0.1 */
export type Issue = typeof Issue.Type;

/** @since 0.0.1 */
export const issue = (reason: Reason, message: string, subjects: ReadonlyArray<string> = []) => ({
	reason,
	message,
	subjects,
});

/**
 * Converts an issue of `PrepareError`, or a `PlanError` itself, to an error diagnostic.
 *
 * @since @next
 */
export const toDiagnostic = ({ reason, message, subjects }: Issue): Diagnostic.Diagnostic<Reason> =>
	Diagnostic.error(reason, { message, subjects });

/**
 * Nothing was read or written.
 *
 * @since 0.0.1
 */
export class PlanError extends Schema.TaggedError<PlanError, { readonly brand: unique symbol }>()(
	"@deltafold/release/PlanError",
	Issue.fields,
) {}

/**
 * Lists every independent problem found during resolution or preparation. Nothing was
 * written.
 *
 * @since 0.0.1
 */
export class PrepareError extends Schema.TaggedError<
	PrepareError,
	{ readonly brand: unique symbol }
>()("@deltafold/release/PrepareError", {
	issues: Schema.Array(Issue),
}) {}

/**
 * Files that the prepared release read have changed since preparation. Nothing was
 * written; prepare the release again and review the new result.
 *
 * @since 0.0.1
 */
export class StalePlan extends Schema.TaggedError<StalePlan, { readonly brand: unique symbol }>()(
	"@deltafold/release/StalePlan",
	{ paths: Schema.Array(Schema.String) },
) {}

/**
 * Applying failed part way. The files this operation changed were restored where they
 * still held its contents. A file holding anything else, which may be another writer's
 * change or a partial write by the failed operation, is left as it is and listed in
 * `unrestored` with `ChangedDuringApply`.
 * Directories created for new files are kept. Restoration is best effort and does not
 * survive a crash.
 *
 * @since 0.0.1
 */
export class ApplyFailed extends Schema.TaggedError<
	ApplyFailed,
	{ readonly brand: unique symbol }
>()("@deltafold/release/ApplyFailed", {
	path: Schema.String,
	cause: Schema.Unknown,
	restored: Schema.Array(Schema.String),
	unrestored: Schema.Array(Schema.Struct({ path: Schema.String, cause: Schema.Unknown })),
}) {}

/**
 * A file changed while apply was running, so apply left it as it was.
 *
 * @since 0.0.1
 */
export class ChangedDuringApply extends Schema.TaggedError<
	ChangedDuringApply,
	{ readonly brand: unique symbol }
>()("@deltafold/release/ChangedDuringApply", { path: Schema.String }) {}
