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
import { Command, Flag } from "effect/cli";

import manifest from "../package.json" with { type: "json" };
import { generate } from "./generate.ts";
import * as TypeDoc from "./typedoc.ts";

const command = Command.make(
	"api-reference",
	{
		out: Flag.Directory("out").pipe(
			Flag.withDescription("Directory to write MDX pages and meta.json files to"),
		),
		packages: Flag.String("package").pipe(
			Flag.atLeast(0),
			Flag.withDescription("Generate only this package; repeat for more"),
		),
	},
	({ out, packages }) =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const root = path.resolve(
				path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
				"../../..",
			);
			const generated = yield* generate({
				root,
				out: path.resolve(out),
				...(packages.length === 0 ? {} : { packages }),
			});
			yield* Effect.log(`Generated ${generated.map((pkg) => pkg.name).join(", ")}`);
		}),
).pipe(Command.withDescription("Generate API reference pages for workspace packages"));

const services = NodeChildProcessSpawner.layer.pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			NodeFileSystem.layer,
			NodePath.layer,
			NodeStdio.layer,
			NodeTerminal.layer,
			TypeDoc.layer,
		),
	),
);

Command.run(command, { version: manifest.version }).pipe(
	// This is the entry point.
	// oxlint-disable-next-line effecttsgo/strict-effect-provide
	Effect.provide(services),
	NodeRuntime.runMain,
);
