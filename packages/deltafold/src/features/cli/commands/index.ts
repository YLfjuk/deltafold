import { Command } from "effect/cli";

import type { Definition } from "../definition.ts";
import { changelog } from "./changelog.ts";
import { destinations } from "./destinations.ts";
import { guide } from "./guide.ts";
import { migrate } from "./migrate.ts";
import { plan } from "./plan.ts";
import { validate } from "./validate.ts";

export const commands = (definition: Definition) => {
	const { handlers, releases } = definition;

	return Command.make(definition.name).pipe(
		Command.withDescription(definition.description),
		Command.withSubcommands([
			validate(definition),
			plan(definition),
			destinations(definition, "upgrade"),
			destinations(definition, "downgrade"),
			...(handlers === undefined ? [] : [migrate(definition, handlers)]),
			guide(definition),
			...(releases === undefined ? [] : [changelog(definition, releases)]),
		]),
	);
};
