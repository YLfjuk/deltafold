import type { RangeHandler } from "../foundation/dependency.ts";
import { form, rewrite, satisfies } from "../foundation/npm/index.ts";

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
