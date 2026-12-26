import type { ManifestHandler } from "../foundation/adapter.ts";
import type { RangeHandler } from "../foundation/dependency.ts";
import {
	form,
	manifestKinds,
	readManifest,
	rewrite,
	satisfies,
	setRange,
	setVersion,
} from "../foundation/npm/index.ts";

/**
 * Built-in npm range handling. Preserves `workspace:` and `catalog:` text, checks
 * satisfaction with npm SemVer range rules, validates target versions as canonical SemVer,
 * strips build metadata from emitted ranges, and rewrites `^`, `~`, and exact ranges.
 *
 * @since @next
 */
export const ranges: RangeHandler = {
	check: (requirement, version) => {
		const parsed = form(requirement.range);

		if (parsed._tag === "Preserved") return "preserved";

		return satisfies(requirement.range, version) ? "satisfied" : "unsatisfied";
	},
	rewrite: (requirement, version) => {
		const parsed = form(requirement.range);
		return parsed._tag === "Rewritable" ? rewrite(parsed, version) : undefined;
	},
};

/**
 * Reads and edits `package.json`, or the npm manifest at `path`, and keeps its formatting.
 * The `dependencies`, `peerDependencies`, `optionalDependencies`, and `devDependencies`
 * fields map to the `prod`, `peer`, `optional`, and `dev` kinds.
 *
 * @example
 * ```ts
 * export default definePackage(widgets, {
 * 	manifest: Npm.manifest({ path: "package.template.json" }),
 * });
 * ```
 *
 * @since @next
 */
export const manifest = (options: { readonly path?: string } = {}): ManifestHandler => ({
	name: "npm",
	path: options.path ?? "package.json",
	kinds: manifestKinds,
	read: readManifest,
	setVersion,
	setRange,
	followUp: "Run your package manager's install command to update the lockfile.",
});
