import type { DependencyRecord } from "../../foundation/dependency.ts";
import type { ReleasePlan } from "../planning/index.ts";

/** The dependency facts that release metadata records for a planned version. */
export const dependencyRecords = (
	dependencies: ReadonlyArray<ReleasePlan.PlannedDependency>,
): ReadonlyArray<DependencyRecord> =>
	dependencies.map(({ dependency, kind, from, to, version }) => ({
		dependency,
		kind,
		...(from === undefined ? {} : { from }),
		...(to === undefined ? {} : { to }),
		version,
	}));
