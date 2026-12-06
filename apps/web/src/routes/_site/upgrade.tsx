import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";

import { siteConfig } from "@/configs/site";
import type { Selection } from "@/features/upgrade-guide";
import {
	findGuidePackage,
	guidePackages,
	routePolicies,
	versionsOf,
} from "@/features/upgrade-guide";
import { seo } from "@/lib/seo";
import { Upgrade } from "@/pages/upgrade";

const description =
	"Pick two versions of a package and read the upgrade guide its history resolves.";

const Search = Schema.Struct({
	package: Schema.optionalKey(Schema.String),
	from: Schema.optionalKey(Schema.String),
	to: Schema.optionalKey(Schema.String),
	policy: Schema.optionalKey(Schema.Literals(routePolicies)),
});

export const Route = createFileRoute("/_site/upgrade")({
	validateSearch: Schema.toStandardSchemaV1(Search),
	head: (): ReturnType<typeof seo> =>
		seo({ title: `Upgrade calculator | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

/** Fills in the first package and its oldest and newest versions. */
function selectionOf(search: typeof Search.Type): Selection {
	const entry = findGuidePackage(search.package ?? "") ?? guidePackages[0];
	const versions = entry === undefined ? [] : versionsOf(entry);

	return {
		package: entry?.id ?? "",
		from: search.from ?? versions[0] ?? "",
		to: search.to ?? versions.at(-1) ?? "",
		...(search.policy === undefined ? {} : { policy: search.policy }),
	};
}

function Page() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<Upgrade
			description={description}
			selection={selectionOf(search)}
			onChange={(selection) => navigate({ search: selection, replace: true })}
		/>
	);
}
