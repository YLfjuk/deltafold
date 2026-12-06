import { Effect, Layer, Result, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";

import { siteConfig } from "@/configs/site";
import {
	findGuidePackage,
	guidePackages,
	routePolicies,
	upgradeGuide,
	versionsOf,
} from "@/features/upgrade-guide";
import type { RoutePath } from "@/lib/router";
import { absoluteUrl } from "@/lib/seo";
import manifest from "../../package.json" with { type: "json" };

export const mcpRoute = "/api/mcp" satisfies RoutePath;

const GuideFailure = Schema.Struct({
	code: Schema.Literals(["unknown-package", "unresolvable"]),
	message: Schema.String,
});

const ListPackages = Tool.make("list_packages", {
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

const GetMigrationGuide = Tool.make("get_migration_guide", {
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
	failure: GuideFailure,
})
	.annotate(Tool.Title, "Get migration guide")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

const tools = Toolkit.make(ListPackages, GetMigrationGuide);

const handlers = tools.toLayer({
	list_packages: () =>
		Effect.succeed({
			packages: guidePackages.map((entry) => ({
				id: entry.id,
				name: entry.package.name,
				example: entry.example,
				versions: versionsOf(entry),
			})),
		}),
	get_migration_guide: ({ package: id, ...request }) => {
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
	},
});

const server = McpServer.toolkit(tools).pipe(
	Layer.provide(handlers),
	Layer.provide(
		// Each request runs its own server, so no state ties a client to one server instance.
		McpServer.layerHttpRequestScoped({
			name: siteConfig.name,
			version: manifest.version,
			description: siteConfig.description,
			websiteUrl: absoluteUrl("/"),
			path: mcpRoute,
			protocols: [McpProtocol.v2026_07_28],
		}),
	),
	Layer.provide(HttpServer.layerServices),
);

/** Built once per server instance and shared by every request. */
export const mcp = HttpRouter.toWebHandler(server, { disableLogger: true });
