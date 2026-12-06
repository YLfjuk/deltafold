import { Effect, Result } from "effect";
import { Command } from "effect/cli";

import { History } from "../../planning/index.ts";
import * as Flags from "../arguments/flags.ts";
import type { Definition } from "../definition.ts";
import { fail, resolveProblem, schemaVersion } from "../failure.ts";
import * as Encode from "../output/encode.ts";
import * as Render from "../output/render.ts";
import { Output, stringify } from "../output/service.ts";
import { examples, programOf, withOutput } from "../program.ts";

export const destinations = (definition: Definition, kind: "upgrade" | "downgrade") => {
	const command = `${kind}s`;

	return Command.make(
		command,
		{ from: Flags.from },
		(input, commandPath?: ReadonlyArray<string>) =>
			withOutput(
				programOf(definition, commandPath),
				command,
			)(
				Effect.gen(function* () {
					const output = yield* Output;
					const { history, name } = definition.package;
					const found =
						kind === "upgrade"
							? History.upgrades(history, { from: input.from })
							: History.downgrades(history, { from: input.from });

					if (Result.isFailure(found)) {
						return yield* fail(
							resolveProblem(found.failure, (extra) => [
								command,
								"--from",
								input.from,
								...extra,
							]),
						);
					}

					return yield* output.result(
						output.json
							? stringify({
									schemaVersion,
									package: name,
									from: input.from,
									direction: kind,
									destinations: found.success.map(Encode.destination),
								})
							: Render.destinations(input.from, kind, found.success, output.out),
					);
				}),
			),
	).pipe(
		Command.withDescription(
			`List versions reachable by ${kind} from a version, with their routes`,
		),
		Command.withExamples(
			examples([{ args: "--from 1.0.0", description: `List ${kind} destinations` }]),
		),
	);
};
