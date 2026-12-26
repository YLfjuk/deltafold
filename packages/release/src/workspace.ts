/**
 * Package locations and manifests for `@deltafold/release`.
 *
 * @packageDocumentation
 */

export { definePackage, Workspace } from "./features/workspace/index.ts";
export type { PackageOptions, PackageRegistration } from "./features/workspace/index.ts";
export type {
	Adapter,
	Manifest,
	ManifestHandler,
	RangeEdit,
	VersionEdit,
} from "./foundation/adapter.ts";
