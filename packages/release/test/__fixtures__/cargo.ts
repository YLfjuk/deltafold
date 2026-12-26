import { Order, Result, SemVer } from "effect";

import type { Adapter, ManifestHandler } from "@deltafold/release/workspace";

const kindBySection: Partial<Record<string, string>> = {
	dependencies: "prod",
	"build-dependencies": "build",
};
const assignment = /^([\w-]+) = "?([^"]*)"?$/;

const parse = (text: string) => {
	let section = "";

	return text.split("\n").map((line) => {
		const header = /^\[([\w-]+)\]$/.exec(line)?.[1];
		section = header ?? section;
		const [, key, value] = assignment.exec(line) ?? [];

		return { line, section, key, value };
	});
};

const replace = (
	text: string,
	matches: (section: string, key: string | undefined) => boolean,
	{ from, to }: { readonly from: string; readonly to: string },
) => {
	const entries = parse(text);
	const index = entries.findIndex(({ section, key }) => matches(section, key));
	const line = entries[index]?.line;

	return line === undefined
		? Result.fail("the entry is missing")
		: Result.succeed(
				entries
					.map((entry, position) =>
						position === index ? line.replace(from, to) : entry.line,
					)
					.join("\n"),
			);
};

const manifest: Adapter["manifest"] = (options = {}): ManifestHandler => ({
	name: "cargo",
	path: options.path ?? "Cargo.toml",
	kinds: ["prod", "build"],
	read: (text) => {
		const entries = parse(text);
		const own = (name: string) =>
			entries.find(({ section, key }) => section === "package" && key === name)?.value;

		if (!text.includes("[package]")) return Result.fail("it has no [package] section");

		return Result.succeed({
			name: own("name"),
			version: own("version"),
			private: own("publish") === "false",
			requirements: entries.flatMap(({ section, key, value }) => {
				const kind = kindBySection[section];

				return kind === undefined || key === undefined
					? []
					: { dependency: key, kind, range: value };
			}),
		});
	},
	setVersion: (text, edit) =>
		replace(text, (section, key) => section === "package" && key === "version", edit),
	setRange: (text, { dependency, kind, ...edit }) =>
		replace(
			text,
			(section, key) => kindBySection[section] === kind && key === dependency,
			edit,
		),
	followUp: "Run cargo update --workspace.",
});

/** Reads the parts of Cargo.toml the tests write. A bare range means a caret range. */
export const Cargo: Adapter = {
	manifest,
	ranges: {
		check: ({ range }, version) => {
			const from = Result.getOrThrow(SemVer.parse(range));
			const to = Result.getOrThrow(SemVer.parse(version));

			return from.major === to.major && Order.isLessThanOrEqualTo(SemVer.Order)(from, to)
				? "satisfied"
				: "unsatisfied";
		},
		rewrite: (_, version) => version,
	},
};

/** The same format, with versions kept outside the manifest. */
export const VersionlessCargo: Adapter = {
	...Cargo,
	manifest: (options) => {
		const { setVersion: _, ...handler } = manifest(options);

		return handler;
	},
};
