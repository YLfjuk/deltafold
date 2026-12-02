#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { Cli } from "deltafold/cli";
import { root } from "../../command.ts";
import * as PackageConfig from "../../configs/package.ts";

Cli.run(root, { version: PackageConfig.version }).pipe(
	Effect.provide(NodeServices.layer),
	NodeRuntime.runMain,
);
