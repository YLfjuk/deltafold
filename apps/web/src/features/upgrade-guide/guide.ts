import { Result } from "effect";

import { History } from "deltafold";
import type { Plan } from "deltafold";
import { Changelog } from "deltafold/changelog";
import * as Html from "deltafold/html";
import * as Markdown from "deltafold/markdown";
import type { GuidePackage } from "./packages";

export const routePolicies = [
	"prefer-shortcuts",
	"fewest-actions",
	"fewest-migrations",
	"lowest-cost",
] as const satisfies ReadonlyArray<History.RoutePolicy>;

export type GuideRequest = {
	readonly from: string;
	readonly to: string;
	/** Picks one route when several connect the versions. */
	readonly policy?: History.RoutePolicy;
	/** Selects a route by identifier, ahead of `policy`. */
	readonly route?: string;
};

export type UpgradeGuide = {
	readonly package: string;
	readonly from: string;
	readonly to: string;
	readonly direction: Plan.RequestDirection;
	/** The route identifier, such as `1.0.0>[1-to-2]>2.0.0`. */
	readonly route: string;
	/** The description of each action the plan runs, in order. */
	readonly actions: ReadonlyArray<string>;
	readonly markdown: string;
	readonly html: string;
};

const changelog = Changelog.make();

/** Resolves the plan between two versions and renders its upgrade or downgrade guide. */
export function upgradeGuide(
	entry: GuidePackage,
	request: GuideRequest,
): Result.Result<UpgradeGuide, History.ResolveError> {
	return Result.map(History.resolve(entry.package.history, request), (plan) => {
		const document = changelog.upgrade(plan, { package: entry.package });

		return {
			package: entry.package.name,
			from: plan.from.id,
			to: plan.to.id,
			direction: plan.direction,
			route: plan.route.id,
			actions: plan.occurrences.map((occurrence) => occurrence.action.description),
			markdown: Markdown.render(document),
			html: Html.render(document),
		};
	});
}

/** The identifiers of the routes that connect two versions, or none when one route does. */
export function routeChoices(entry: GuidePackage, from: string, to: string): ReadonlyArray<string> {
	const result = History.resolve(entry.package.history, { from, to });

	return Result.isFailure(result) && result.failure._tag === "deltafold/AmbiguousRoute"
		? result.failure.candidates.map((candidate) => candidate.id)
		: [];
}
