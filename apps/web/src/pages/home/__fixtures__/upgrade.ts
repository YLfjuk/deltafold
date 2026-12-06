// The homepage shows the regions of this file. The rest declares what the snippet leaves out.
import { Result } from "effect";

import { Action, History, Migration, Shortcut, Version } from "deltafold";

const RenameKey = Action.define<{ file: string; from: string; to: string }>("config.rename", {
	describe: ({ file, from, to }) => `In ${file}, rename "${from}" to "${to}"`,
});

const renameRetries = RenameKey.make("rename-retries", {
	file: "app.json",
	from: "retries",
	to: "maxRetries",
});
const renameTimeout = RenameKey.make("rename-timeout", {
	file: "app.json",
	from: "timeout",
	to: "requestTimeout",
});
const v1 = Version.make("1.0.0", { changes: [] });
const v1_2 = Version.make("1.2.0", { previous: v1, changes: [] });
const v2 = Version.make("2.0.0", { previous: v1_2, changes: [] });
const toV1_2 = Migration.make("1.0.0-to-1.2.0", { from: v1, to: v1_2 })`${renameRetries}`;
const toV2 = Migration.make("1.2.0-to-2.0.0", { from: v1_2, to: v2 })`${renameTimeout}`;
const directToV2 = Migration.make("direct-to-2.0.0", {
	from: v1,
	to: v2,
})`${renameRetries}${renameTimeout}`;

// #region history
const fastPath = Shortcut.make("1-to-2", {
	from: v1,
	to: v2,
	replaces: [toV1_2, toV2],
	migrations: [directToV2],
});

export const history = History.make({
	versions: [v1, v1_2, v2],
	migrations: [toV1_2, toV2],
	shortcuts: [fastPath],
});
// #endregion history

// #region plan
const resolved = History.resolve(history, {
	from: "1.0.0",
	to: "2.0.0",
	policy: "prefer-shortcuts",
});

if (Result.isFailure(resolved)) throw resolved.failure;

const route = resolved.success.route.id;
// "1.0.0>[1-to-2]>2.0.0"

const steps = resolved.success.occurrences.map((step) => step.action.description);
// [
//   'In app.json, rename "retries" to "maxRetries"',
//   'In app.json, rename "timeout" to "requestTimeout"',
// ]
// #endregion plan

export { route, steps };
