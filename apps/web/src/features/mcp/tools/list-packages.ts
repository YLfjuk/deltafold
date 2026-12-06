import { Effect, Schema } from "effect";
import { Tool } from "effect/ai";

import { guidePackages, versionsOf } from "@/features/upgrade-guide";

export const ListPackages = Tool.make("list_packages", {
	description:
		"List the packages whose upgrade guides get_migration_guide resolves, with their versions.",
	success: Schema.Struct({
		packages: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				name: Schema.String,
				example: Schema.Boolean,
				versions: Schema.Array(Schema.String),
			}),
		),
	}),
})
	.annotate(Tool.Title, "List packages")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

export const listPackages = Effect.succeed({
	packages: guidePackages.map((entry) => ({
		id: entry.id,
		name: entry.package.name,
		example: entry.example,
		versions: versionsOf(entry),
	})),
});
