import { Effect } from "effect";
import { Command } from "effect/cli";

import * as Plan from "../../../foundation/plan.ts";
import * as Flags from "../arguments/flags.ts";
import { resolve, selectionArgs } from "../arguments/selection.ts";
import type { Definition } from "../definition.ts";
import { invocation, schemaVersion } from "../failure.ts";
import * as Encode from "../output/encode.ts";
import * as Render from "../output/render.ts";
import { Output, stringify } from "../output/service.ts";
import { examples, programOf, withOutput } from "../program.ts";

const command = "plan";

export const plan = (definition: Definition) =>
	Command.make(
		command,
		{
			from: Flags.from,
			to: Flags.to,
			route: Flags.route,
			policy: Flags.policy,
			explain: Flags.explain,
		},
		(input, commandPath?: ReadonlyArray<string>) =>
			withOutput(
				programOf(definition, commandPath),
				command,
			)(
				Effect.gen(function* () {
					const output = yield* Output;
					const args = [
						...selectionArgs(command, input),
						...(input.explain ? ["--explain"] : []),
					];
					const resolved = yield* resolve(definition, input, args);
					yield* output.result(
						output.json
							? stringify({
									schemaVersion,
									package: definition.package.name,
									plan: Encode.plan(resolved),
								})
							: Render.plan(
									definition.package.name,
									resolved,
									input.explain,
									output.out,
								),
					);

					if (definition.handlers !== undefined && !Plan.isEmpty(resolved)) {
						const next = invocation(output.program, false, [
							...selectionArgs("migrate", input),
							"--route",
							resolved.route.id,
							"--dry-run",
						]);
						yield* output.diagnostic([
							"",
							"Preview with prepare phases, without applying actions:",
							`    ${output.err.bold(next.command)}`,
						]);
					}
				}),
			),
	).pipe(
		Command.withDescription(
			"Resolve the route and instructions between two versions. Runs no handlers or prepare phases.",
		),
		Command.withExamples(
			examples([
				{ args: "--from 1.0.0 --to 2.0.0", description: "Show the planned instructions" },
				{ args: "--from 1.0.0 --to 2.0.0 --json", description: "Print the plan as JSON" },
			]),
		),
	);
