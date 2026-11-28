/**
 * Code shown in the homepage showcase. `test/features/landing/examples.test.ts` runs the same
 * calls against the workspace packages and checks the results printed here.
 */

export const upgradeRoute = "1.0.0>[1-to-2]>2.0.0";

export const upgradeInstructions = [
	'In app.json, rename "retries" to "maxRetries"',
	'In app.json, rename "timeout" to "requestTimeout"',
] as const;

export const releaseVersions = [
	["@acme/widgets", "2.0.0", "changes"],
	["@acme/adapter", "2.0.0", "alignment"],
] as const;

export const changelogMarkdown = `# @acme/widgets

## 2.0.0

### Major Changes

- Rename the timeout option to requestTimeout.

### Updated Dependencies

- \`@acme/core@1.1.0\``;

export type Language = "ts" | "md";

export type Panel = {
	readonly title: string;
	readonly badge: string;
	readonly language: Language;
	readonly code: string;
};

export type Example = {
	readonly id: "upgrade" | "release" | "changelog";
	readonly label: string;
	readonly input: Panel;
	readonly output: Panel;
};

const quote = (value: string) => JSON.stringify(value);

export const examples: ReadonlyArray<Example> = [
	{
		id: "upgrade",
		label: "Upgrade plan",
		input: {
			title: ".deltafold/history.ts",
			badge: "input",
			language: "ts",
			code: `const fastPath = Shortcut.make("1-to-2", {
  from: v1,
  to: v2,
  replaces: [toV1_2, toV2],
  migrations: [directToV2],
});

export const history = History.make({
  versions: [v1, v1_2, v2],
  migrations: [toV1_2, toV2],
  shortcuts: [fastPath],
});`,
		},
		output: {
			title: "History.resolve(history, …)",
			badge: "plan",
			language: "ts",
			code: `const resolved = History.resolve(history, {
  from: "1.0.0",
  to: "2.0.0",
  policy: "prefer-shortcuts",
});

resolved.success.route.id;
// ${quote(upgradeRoute)}

resolved.success.occurrences.map(
  (occurrence) => occurrence.action.description,
);
// [
${upgradeInstructions.map((line) => `//   '${line}',`).join("\n")}
// ]`,
		},
	},
	{
		id: "release",
		label: "Release",
		input: {
			title: "scripts/release.ts",
			badge: "pending change",
			language: "ts",
			code: `// .deltafold/changes/timeout.ts
export const timeout = ProjectChange.make(
  "rename-timeout",
  { bump: "major", area: "api" },
)\`Rename timeout to requestTimeout.\`;

const planned = release.plan({
  packages: [{ package: widgets, changes: [timeout] }, adapter],
});`,
		},
		output: {
			title: "release.plan(…)",
			badge: "plan",
			language: "ts",
			code: `planned.success.versions.map((planned) => [
  planned.package,
  planned.version.id,
  planned.reason,
]);
// [
${releaseVersions.map((row) => `//   [${row.map(quote).join(", ")}],`).join("\n")}
// ]`,
		},
	},
	{
		id: "changelog",
		label: "Changelog",
		input: {
			title: "scripts/changelog.ts",
			badge: "source",
			language: "ts",
			code: `const changelog =
  Changelog.make<ReleaseChangelog.DependencyMetadata>({
    sections: ReleaseChangelog.bySignificance,
    plugins: [ReleaseChangelog.dependencies()],
  });

Markdown.render(
  changelog.history(widgets, { releases }),
);`,
		},
		output: {
			title: "CHANGELOG.md",
			badge: "rendered",
			language: "md",
			code: changelogMarkdown,
		},
	},
];
