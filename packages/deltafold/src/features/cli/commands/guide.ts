import { Effect, Option } from "effect";
import { Command } from "effect/cli";

import * as Flags from "../arguments/flags.ts";
import { resolve, selectionArgs } from "../arguments/selection.ts";
import type { Definition } from "../definition.ts";
import { emitDocument, renderDocument } from "../output/document.ts";
import { examples, programOf, withOutput } from "../program.ts";

const command = "guide";

export const guide = (definition: Definition) =>
	Command.make(
		command,
		{
			from: Flags.from,
			to: Flags.to,
			route: Flags.route,
			policy: Flags.policy,
			explain: Flags.explain,
			format: Flags.format,
			output: Flags.output,
		},
		(input, commandPath?: ReadonlyArray<string>) =>
			withOutput(
				programOf(definition, commandPath),
				command,
			)(
				Effect.gen(function* () {
					const args = [
						...selectionArgs(command, input),
						...(input.explain ? ["--explain"] : []),
						...(input.format === "markdown" ? [] : ["--format", input.format]),
						...(Option.isSome(input.output) ? ["--output", input.output.value] : []),
					];
					const plan = yield* resolve(definition, input, args);
					const document = definition.changelog.upgrade(plan, {
						package: definition.package,
						explain: input.explain,
					});
					const content = yield* renderDocument(document, input.format);
					yield* emitDocument(definition, "guide", content, input.format, input.output);
				}),
			),
	).pipe(
		Command.withDescription("Render the upgrade or downgrade guide between two versions"),
		Command.withExamples(
			examples([
				{ args: "--from 1.0.0 --to 2.0.0", description: "Print the guide as Markdown" },
				{
					args: "--from 1.0.0 --to 2.0.0 --format html --output guide.html",
					description: "Write the guide as HTML",
				},
			]),
		),
	);
