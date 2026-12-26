import { Command } from "effect/cli";
import type { GlobalFlag } from "effect/cli";

import type * as Action from "../../foundation/action.ts";
import type * as Change from "../../foundation/change.ts";
import { Changelog } from "../documents/index.ts";
import type { Handler, Observer } from "../execution/index.ts";
import type { Package } from "../package.ts";
import type { Release } from "../release.ts";
import { changelog } from "./commands/changelog.ts";
import { destinations } from "./commands/destinations.ts";
import { guide } from "./commands/guide.ts";
import { migrate } from "./commands/migrate.ts";
import { plan } from "./commands/plan.ts";
import { validate } from "./commands/validate.ts";
import type { Definition } from "./definition.ts";
import { CliFailure, schemaVersion } from "./failure.ts";
import type { Reason } from "./failure.ts";

export { CliFailure, schemaVersion, type Reason };

/**
 * Only `migrate` calls a loader, so help and the inspection commands never import handler
 * modules.
 *
 * @since @next
 */
export type Handlers<H> =
	| ReadonlyArray<H>
	| (() => ReadonlyArray<H> | PromiseLike<ReadonlyArray<H>>);

/**
 * Only `migrate` calls a loader.
 *
 * @since @next
 */
export type Observers<O> =
	| ReadonlyArray<O>
	| (() => ReadonlyArray<O> | PromiseLike<ReadonlyArray<O>>);

/** Installed by `Cli.run` or another root command. */
type Settings = GlobalFlag.Setting.Identifier<"json"> | GlobalFlag.Setting.Identifier<"no-color">;

/** @since @next */
export type Options<
	A extends Action.Any,
	H extends Handler.Handler<A, any, any>,
	O extends Observer.Any,
	M,
	C extends object = Change.Metadata,
> = {
	/** The bin name, or the subcommand name when mounted. Defaults to the package name. */
	readonly name?: string;
	/** Defaults to "Plan and run migrations between versions of <package>". */
	readonly description?: string;
	/** Enables the `migrate` command, which checks coverage before it runs any action. */
	readonly handlers?: Handlers<H>;
	/** Run before the CLI's progress observer. Their services join the command's requirements. */
	readonly observers?: Observers<O>;
	/** Used by `guide` and `changelog`. */
	readonly changelog?: Changelog.Changelog<M, C>;
	/** One entry per released version. Enables the `changelog` command. */
	readonly releases?: ReadonlyArray<Release<M>> | (() => ReadonlyArray<Release<M>>);
};

/** Defers an array or loader until a command needs it. */
const loader = <T>(
	value: ReadonlyArray<T> | (() => ReadonlyArray<T> | PromiseLike<ReadonlyArray<T>>) | undefined,
) =>
	value === undefined
		? undefined
		: async () => (typeof value === "function" ? await value() : value);

const root = (definition: Definition) => {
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

/**
 * Has `validate`, `plan`, `upgrades`, `downgrades`, and `guide`, plus `migrate` with
 * `handlers` and `changelog` with `releases`. Building the command and showing help never
 * load handlers, run prepare phases, or touch consumer files.
 *
 * Besides the handlers' and observers' services, the command requires the shared `--json`
 * and `--no-color` settings. `Cli.run` installs them; another root installs `Cli.Json` and
 * `Cli.NoColor` with `Command.withGlobalFlags`. `effect/cli` is unstable in Effect 4, so
 * the command type can change with Effect releases.
 *
 * @example
 * ```ts
 * import { NodeRuntime, NodeServices } from "@effect/platform-node";
 * import { Effect } from "effect";
 * import { Cli, Command } from "deltafold/cli";
 *
 * const widgetsCommand = Command.make(widgets, {
 * 	name: "widgets-migrate",
 * 	handlers: () => import("./handlers.js").then((module) => module.handlers),
 * });
 *
 * Cli.run(widgetsCommand, { version: "2.0.0" }).pipe(
 * 	Effect.provide(NodeServices.layer),
 * 	NodeRuntime.runMain,
 * );
 * ```
 *
 * @since @next
 */
export const make = <
	A extends Action.Any,
	H extends Handler.Handler<A, any, any> = never,
	O extends Observer.Any = never,
	M = never,
	C extends object = Change.Metadata,
>(
	pkg: Package<A>,
	options: Options<A, H, O, M, C> = {},
): Command.Command<
	string,
	any,
	any,
	CliFailure,
	Handler.Services<H> | Observer.Services<O> | Settings | Command.Environment
> => {
	const { handlers, observers, releases } = options;
	const command: Command.Command<string, any, any, CliFailure, Settings | Command.Environment> =
		root({
			name: options.name ?? pkg.name,
			description:
				options.description ?? `Plan and run migrations between versions of ${pkg.name}`,
			package: pkg,
			changelog: options.changelog ?? Changelog.make(),
			releases:
				releases === undefined
					? undefined
					: typeof releases === "function"
						? releases
						: () => releases,
			handlers: loader(handlers),
			observers: loader(observers),
		});

	return command;
};
