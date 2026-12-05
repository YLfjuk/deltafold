import { Effect } from "effect";
import { Command } from "effect/cli";

import { History } from "../../planning/index.ts";
import type { Definition } from "../definition.ts";
import { CliFailure, schemaVersion } from "../failure.ts";
import * as Encode from "../output/encode.ts";
import * as Render from "../output/render.ts";
import { Output, stringify } from "../output/service.ts";
import { examples, programOf, withOutput } from "../program.ts";

const command = "validate";

export const validate = (definition: Definition) =>
	Command.make(command, {}, (_input, commandPath?: ReadonlyArray<string>) =>
		withOutput(
			programOf(definition, commandPath),
			command,
		)(
			Effect.gen(function* () {
				const output = yield* Output;
				const { history, name } = definition.package;
				const found = History.validate(history);
				yield* output.result(
					output.json
						? stringify({
								schemaVersion,
								package: name,
								valid: found.length === 0,
								issues: found.map(Encode.issue),
							})
						: Render.issues(
								name,
								found,
								history.versions.length,
								history.migrations.length,
								output.out,
							),
				);
				return yield* found.length === 0
					? Effect.void
					: new CliFailure({
							reason: "invalid_history",
							message: `The history of ${name} has ${Render.plural(found.length, "issue")}`,
							exitCode: 1,
						});
			}),
		),
	).pipe(
		Command.withDescription("Check the history's declarations and list every issue"),
		Command.withExamples(examples([{ args: "", description: "Check the declarations" }])),
	);
