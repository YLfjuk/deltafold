import { Flag } from "effect/cli";

import { formats } from "../../documents/renderers/formats.ts";
import { policies } from "../failure.ts";
import * as Duration from "./duration.ts";

export const from = Flag.String("from").pipe(
	Flag.withMetavar("VERSION"),
	Flag.withDescription("Version to start from"),
);
export const to = Flag.String("to").pipe(
	Flag.withMetavar("VERSION"),
	Flag.withDescription("Version to reach"),
);
export const route = Flag.String("route").pipe(
	Flag.withMetavar("ROUTE"),
	Flag.withDescription("Select a candidate route by its identifier"),
	Flag.optional,
);
export const policy = Flag.Literals("policy", policies).pipe(
	Flag.withDescription("Choose between candidate routes"),
	Flag.optional,
);
export const explain = Flag.Boolean("explain").pipe(
	Flag.withDefault(false),
	Flag.withDescription("Explain instructions that rules removed or replaced"),
);
export const format = Flag.Literals("format", formats).pipe(
	Flag.withDefault("markdown"),
	Flag.withDescription("Document format"),
);
export const output = Flag.String("output").pipe(
	Flag.withMetavar("PATH"),
	Flag.withDescription("Write the document to a file instead of stdout"),
	Flag.optional,
);

export const duration = (name: string, description: string) =>
	Flag.String(name).pipe(
		Flag.withMetavar("DURATION"),
		Flag.withDescription(description),
		Flag.filterMap(
			Duration.parse,
			(text) => `Expected a duration such as 500ms, 30s, or 1m 30s, got "${text}"`,
		),
		Flag.optional,
	);
