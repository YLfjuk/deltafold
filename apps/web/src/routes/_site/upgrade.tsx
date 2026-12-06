import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";

import { siteConfig } from "@/configs/site";
import { parseSelection } from "@/features/upgrade-guide";
import { seo } from "@/lib/seo";
import { Upgrade } from "@/pages/upgrade";

const description =
	"Pick two versions of a package and read the upgrade guide its history resolves.";

// Any strings pass, so a shared link with a bad value still opens the calculator.
const Search = Schema.Struct({
	package: Schema.optionalKey(Schema.String),
	from: Schema.optionalKey(Schema.String),
	to: Schema.optionalKey(Schema.String),
	policy: Schema.optionalKey(Schema.String),
	route: Schema.optionalKey(Schema.String),
});

export const Route = createFileRoute("/_site/upgrade")({
	validateSearch: Schema.toStandardSchemaV1(Search),
	head: (): ReturnType<typeof seo> =>
		seo({ title: `Upgrade calculator | ${siteConfig.name}`, description, path: Route.to }),
	component: Page,
});

function Page() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();

	return (
		<Upgrade
			description={description}
			parsed={parseSelection(search)}
			onChange={(selection) => navigate({ search: selection, replace: true })}
		/>
	);
}
