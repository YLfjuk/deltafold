#!/usr/bin/env node
// effect/cli and the Node stdio, terminal, and process layers it runs on are unstable.
// @effect-diagnostics unstableApiUsage:off
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import * as NodeTerminal from "@effect/platform-node-shared/NodeTerminal";
import { Effect, Layer, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import manifest from "../package.json" with { type: "json" };
import type { Generated } from "./generate.ts";

/** The workspace root, relative to this file. */
const workspaceRoot = Effect.gen(function* () {
	const path = yield* Path.Path;

	return path.resolve(
		path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
		"../../..",
	);
});

// TypeDoc and TypeScript are slow to load, so they load only after the arguments parse.
const generator = Effect.promise(() => import("./generate.ts"));
const typeDoc = Layer.unwrap(Effect.promise(async () => (await import("./typedoc.ts")).layer));

// Resolving an empty path would target the working directory.
const outFlag = (description: string) =>
	Flag.String("out").pipe(
		Flag.filter(
			(out) => out.trim() !== "",
			() => "The output directory must not be empty",
		),
		Flag.withDescription(description),
	);

const report = (generated: Generated) =>
	Effect.log(
		`Generated ${generated.packages.map((pkg) => pkg.name).join(", ")}: ` +
			`${generated.written.length} written, ${generated.removed.length} removed`,
	);

const workspace = Command.make(
	"workspace",
	{
		out: outFlag(
			"Directory that gets one directory per package. Without --package, everything else in it is removed",
		),
		packages: Flag.String("package").pipe(
			Flag.atLeast(0),
			Flag.withDescription("Generate only this package, by name or id; repeat for more"),
		),
	},
	({ out, packages }) =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const { generateWorkspace } = yield* generator;
			const generated = yield* generateWorkspace({
				root: yield* workspaceRoot,
				out: path.resolve(out),
				...(packages.length === 0 ? {} : { packages }),
			});
			yield* report(generated);
		}),
).pipe(
	Command.withDescription("Generate every package, each in its own directory"),
	Command.provide(typeDoc),
);

const pkg = Command.make(
	"package",
	{
		target: Argument.String("package").pipe(
			Argument.withDescription("The package's name or id"),
		),
		out: outFlag("Directory to write the package's pages to. Everything else in it is removed"),
	},
	({ target, out }) =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const { generatePackage } = yield* generator;
			const generated = yield* generatePackage({
				root: yield* workspaceRoot,
				package: target,
				out: path.resolve(out),
			});
			yield* report(generated);
		}),
).pipe(
	Command.withDescription("Generate one package straight into a directory"),
	Command.provide(typeDoc),
);

const command = Command.make("api-reference").pipe(
	Command.withDescription("Generate API reference pages for workspace packages"),
	Command.withSubcommands([workspace, pkg]),
);

const services = NodeChildProcessSpawner.layer.pipe(
	Layer.provideMerge(
		Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeStdio.layer, NodeTerminal.layer),
	),
);

Command.run(command, { version: manifest.version }).pipe(
	// oxlint-disable-next-line effecttsgo/strict-effect-provide -- this is the entry point
	Effect.provide(services),
	NodeRuntime.runMain,
);
