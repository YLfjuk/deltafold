const sources = import.meta.glob<string>("./__fixtures__/*.ts", {
	query: "?raw",
	import: "default",
	eager: true,
});

function snippet(name: string): string {
	const source = sources[`./__fixtures__/${name}.ts`];

	if (source === undefined) throw new Error(`No snippet "${name}".`);

	return source;
}

const upgradeSource = snippet("upgrade");
const releaseSource = snippet("release");
const changelogSource = snippet("changelog");

/**
 * Code shown in the homepage showcase. The TypeScript comes from regions of the type-checked
 * files in `__fixtures__/`, and `test/pages/home/examples.test.ts` runs those files and
 * checks the results their comments print.
 */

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

/** The lines between `// #region <name>` and `// #endregion <name>`, indented with spaces. */
export function region(source: string, name: string): string {
	const lines = source.replaceAll("\r\n", "\n").split("\n");
	const start = lines.indexOf(`// #region ${name}`);
	const end = lines.indexOf(`// #endregion ${name}`);

	if (start === -1 || end <= start) throw new Error(`The snippet has no region "${name}".`);

	return lines
		.slice(start + 1, end)
		.map((line) => line.replaceAll("\t", "  "))
		.join("\n")
		.trim();
}

export const examples: ReadonlyArray<Example> = [
	{
		id: "upgrade",
		label: "Upgrade plan",
		input: {
			title: ".deltafold/history.ts",
			badge: "input",
			language: "ts",
			code: region(upgradeSource, "history"),
		},
		output: {
			title: "History.resolve(history, …)",
			badge: "plan",
			language: "ts",
			code: region(upgradeSource, "plan"),
		},
	},
	{
		id: "release",
		label: "Release",
		input: {
			title: "scripts/release.ts",
			badge: "pending change",
			language: "ts",
			code: region(releaseSource, "change"),
		},
		output: {
			title: "release.plan(…)",
			badge: "plan",
			language: "ts",
			code: region(releaseSource, "plan"),
		},
	},
	{
		id: "changelog",
		label: "Changelog",
		input: {
			title: "scripts/changelog.ts",
			badge: "source",
			language: "ts",
			code: region(changelogSource, "render"),
		},
		output: {
			title: "CHANGELOG.md",
			badge: "rendered",
			language: "md",
			code: changelogMarkdown,
		},
	},
];
