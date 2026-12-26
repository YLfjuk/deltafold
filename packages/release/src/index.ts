export {
	Annotate,
	DependentsPolicy,
	File,
	heads,
	ReleaseDraft,
	ReleaseGroup,
	ReleasePlan,
	ReleaseStep,
	Replace,
} from "./features/planning/index.ts";
/** @since 0.0.1 */
export * as ReleaseChange from "./features/release-change.ts";
export { ReleaseFiles, ReleaseSource } from "./features/workspace/index.ts";
/** @since 0.0.1 */
export * as SemVerStrategy from "./features/semver-strategy.ts";
/** @since 0.0.1 */
export * as VersionScheme from "./foundation/version-scheme.ts";
/** @since 0.0.1 */
export * as VersionStrategy from "./foundation/version-strategy.ts";
export type { DependencyMetadata, DependencyRecord } from "./foundation/dependency.ts";
export * from "./foundation/error.ts";
