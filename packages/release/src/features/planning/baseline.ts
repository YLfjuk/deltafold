import { diagnose } from "../../foundation/diagnostic.ts";
import type { VersionScheme } from "../../foundation/version-scheme.ts";
import type { Baseline } from "./release-group.ts";

export const withinDrift = <V>(
	scheme: VersionScheme<V, string>,
	left: V,
	right: V,
	limit: string,
) => {
	if (limit === "any") return true;

	if (limit === "none") return scheme.order(left, right) === 0;

	if (scheme.withinDrift === undefined)
		return diagnose("InvalidInput", `${scheme.name} does not support drift level "${limit}".`, [
			limit,
		]);

	return scheme.withinDrift(left, right, limit);
};

export const selectBaseline = <V>(
	scheme: VersionScheme<V, string>,
	policy: Baseline<string> | undefined,
	members: ReadonlyArray<{ readonly package: string; readonly previous: V }>,
) => {
	const [first] = members;

	if (first === undefined) return undefined;

	const highest = members.reduce(
		(best, member) => (scheme.order(member.previous, best.previous) > 0 ? member : best),
		first,
	);
	const limit =
		policy === "require-matching"
			? "none"
			: typeof policy === "object"
				? policy.maxDrift
				: undefined;

	if (
		limit !== undefined &&
		members.some((member) => !withinDrift(scheme, member.previous, highest.previous, limit))
	) {
		diagnose(
			"BaselineMismatch",
			policy === "require-matching"
				? "The baseline policy requires matching versions."
				: `The starting versions exceed the "${limit}" drift limit.`,
			members.map((member) => `${member.package}@${scheme.encode(member.previous)}`),
		);
	}

	return highest.previous;
};
