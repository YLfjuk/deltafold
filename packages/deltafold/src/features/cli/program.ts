import { Effect, Logger } from "effect";

import * as PackageConfig from "../../configs/package.ts";
import type { Definition } from "./definition.ts";
import { make as makeOutput, Output } from "./output/service.ts";

/**
 * Drops the subcommand from the command path that effect/cli passes a handler. When the
 * path has no subcommand, falls back to the migrator's own name.
 */
export const programOf = (definition: Definition, commandPath: ReadonlyArray<string> | undefined) =>
	commandPath === undefined || commandPath.length < 2
		? [definition.name]
		: commandPath.slice(0, -1);

/** Also keeps Effect logs off stdout, and traces the command in a span named after it. */
export const withOutput =
	(program: ReadonlyArray<string>, command: string) =>
	<A, E, R>(effect: Effect.Effect<A, E, R | Output>) =>
		effect.pipe(
			Effect.provideServiceEffect(Output, makeOutput(program)),
			Effect.provideService(Logger.LogToStderr, true),
			Effect.withSpan(`${PackageConfig.name}/cli.${command}`, {
				attributes: { "deltafold.program": program.join(" ") },
			}),
		);

export const examples =
	(entries: ReadonlyArray<{ readonly args: string; readonly description: string }>) =>
	({ commandPath }: { readonly commandPath: ReadonlyArray<string> }) =>
		entries.map((entry) => ({
			command: `${commandPath.join(" ")} ${entry.args}`,
			description: entry.description,
		}));
