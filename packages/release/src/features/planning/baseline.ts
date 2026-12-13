import { diagnose } from "../../foundation/diagnostic.ts";
import type { VersionScheme } from "../../foundation/version-scheme.ts";
import type { Baseline } from "./release-group.ts";

export const driftCheck = <V>(scheme: VersionScheme<V, string>, limit: string) => {
	if (limit === "any") return () => true;

	if (limit === "none") return (left: V, right: V) => scheme.order(left, right) === 0;

	const levels = scheme.withinDrift;
	const check = levels !== undefined && Object.hasOwn(levels, limit) ? levels[limit] : undefined;

	if (typeof check !== "function")
		return diagnose("InvalidInput", `${scheme.name} does not support drift level "${limit}".`, [
			limit,
		]);

	return check;
};

export const selectBaseline = <V>(
	scheme: VersionScheme<V, string>,
	policy: Baseline<string> | undefined,
	members: ReadonlyArray<{ readonly package: string; readonly previous: V }>,
) => {
	const limit =
		policy === "require-matching"
			? "none"
			: typeof policy === "object"
				? policy.maxDrift
				: undefined;

	const check = limit === undefined ? undefined : driftCheck(scheme, limit);
	const [first] = members;

	if (first === undefined) return undefined;

	const highest = members.reduce(
		(best, member) => (scheme.order(member.previous, best.previous) > 0 ? member : best),
		first,
	);

	if (
		check !== undefined &&
		members.some((member) => !check(member.previous, highest.previous))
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
