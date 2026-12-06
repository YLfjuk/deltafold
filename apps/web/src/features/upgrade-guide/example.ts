import { Action, History, Migration, Package, Shortcut, Version } from "deltafold";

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

/** A made-up package whose history has a shortcut, so the calculator shows a non-empty guide. */
export const widgets = Package.make("@acme/widgets", {
	history: History.make({
		versions: [v1, v1_2, v2],
		migrations: [toV1_2, toV2],
		shortcuts: [
			Shortcut.make("1-to-2", {
				from: v1,
				to: v2,
				replaces: [toV1_2, toV2],
				migrations: [directToV2],
			}),
		],
	}),
});
