import { Effect, Result, Schema } from "effect";
import { Tool } from "effect/ai";

import {
	findGuidePackage,
	guidePackages,
	routePolicies,
	upgradeGuide,
} from "@/features/upgrade-guide";

export const GetMigrationGuide = Tool.make("get_migration_guide", {
	description:
		"Resolve the upgrade or downgrade plan between two versions of a package and return its guide as Markdown.",
	parameters: Schema.Struct({
		package: Schema.String.annotate({ description: "A package id from list_packages." }),
		from: Schema.String.annotate({ description: "The installed version." }),
		to: Schema.String.annotate({ description: "The target version." }),
		policy: Schema.optionalKey(
			Schema.Literals(routePolicies).annotate({
				description: "Picks one route when several connect the versions.",
			}),
		),
		route: Schema.optionalKey(
			Schema.String.annotate({
				description:
					"A route identifier from an unresolvable error that lists several routes. Selects that route.",
			}),
		),
	}),
	success: Schema.Struct({
		package: Schema.String,
		from: Schema.String,
		to: Schema.String,
		direction: Schema.String,
		route: Schema.String,
		actions: Schema.Array(Schema.String),
		markdown: Schema.String,
	}),
	failure: Schema.Struct({
		code: Schema.Literals(["unknown-package", "unresolvable"]),
		message: Schema.String,
	}),
})
	.annotate(Tool.Title, "Get migration guide")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

export function getMigrationGuide({
	package: id,
	...request
}: Tool.Parameters<typeof GetMigrationGuide>) {
	const entry = findGuidePackage(id);

	if (entry === undefined) {
		return Effect.fail({
			code: "unknown-package" as const,
			message: `Unknown package "${id}". Known packages: ${guidePackages.map((known) => known.id).join(", ")}.`,
		});
	}

	return Result.match(upgradeGuide(entry, request), {
		onFailure: (error) =>
			Effect.fail({ code: "unresolvable" as const, message: error.message }),
		onSuccess: ({ html: _html, ...guide }) => Effect.succeed(guide),
	});
}
