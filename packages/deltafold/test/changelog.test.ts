import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Result } from "effect";

import {
	Change,
	Definitions,
	History,
	Migration,
	Package,
	Plan,
	Rule,
	Release,
	Version,
} from "deltafold";
import { Changelog, Document } from "deltafold/changelog";
import * as Html from "deltafold/html";
import * as Markdown from "deltafold/markdown";
import { Release as SubpathRelease } from "deltafold/release";
import {
	addRetryLimit,
	renameTimeout,
	restoreTimeout,
	retriesAdded,
	securityFixed,
	timeoutRenamed,
	timeoutRestored,
} from "./__fixtures__/config.ts";

const thrown = (fn: () => unknown): unknown => {
	try {
		fn();
	} catch (error) {
		return error;
	}

	return undefined;
};

type ReleaseMetadata = {
	readonly releasedAt: string;
	readonly commit: string;
	readonly contributors?: ReadonlyArray<{ readonly name: string; readonly url?: string }>;
};

const v0 = Version.make("0.0.0", { changes: [] });
const v100 = Version.make("1.0.0", { previous: v0, changes: [timeoutRenamed, retriesAdded] });
const v200 = Version.make("2.0.0", { previous: v100, changes: [timeoutRestored, securityFixed] });
const v101 = Version.make("1.0.1", { previous: v100, changes: [securityFixed] });

const configure = Migration.make("1.0.0-to-2.0.0", {
	from: v100,
	to: v200,
	addresses: [timeoutRestored],
})`
	Shared context for version 2.

	${Migration.instruction(addRetryLimit)`Add a retry limit. Start with ${3}.`}

	${Migration.instruction(restoreTimeout)`Restore the timeout option.`}
`;
const initial = Migration.make("0.0.0-to-1.0.0", {
	from: v0,
	to: v100,
	addresses: [timeoutRenamed, retriesAdded],
})`${Migration.instruction(renameTimeout)`Rename the timeout option.`}`;
const patch = Migration.noop("1.0.0-to-1.0.1", {
	from: v100,
	to: v101,
	addresses: [securityFixed],
});

const history = History.make({
	versions: [v0, v100, v200, v101],
	migrations: [initial, configure, patch],
});
const widgets = Package.make("@acme/widgets", { history });

const release0 = Release.make(v0, { releasedAt: "2026-01-01", commit: "aaa111" });
const release100 = Release.make(v100, {
	releasedAt: "2026-06-01",
	commit: "bbb222",
	contributors: [{ name: "Alice", url: "https://example.com/alice" }, { name: "Bob" }],
});
const release101 = Release.make(v101, { releasedAt: "2026-07-01", commit: "ccc333" });
const release200 = Release.make(v200, { releasedAt: "2026-11-06", commit: "ddd444" });
const releases = [release100, release0, release200, release101];

const calls: Array<string> = [];

const contributorsPlugin = Document.Plugin.make<ReleaseMetadata>("contributors", {
	scope: Document.Release,
	at: Document.Body.post,
	resolve: ({ version, metadata }) => {
		calls.push(`contributors:${version.id}`);

		if (!metadata.contributors?.length) return null;

		return Document.Section("contributors", {
			title: Document.Title("Contributors"),
			children: [
				Document.List(
					metadata.contributors.map((person) =>
						person.url === undefined
							? Document.Text(person.name)
							: Document.Link(person.name, person.url),
					),
				),
			],
		});
	},
});

const commitPlugin = Document.Plugin.make<ReleaseMetadata>("commit", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) =>
		Document.Paragraph([
			"Released ",
			metadata.releasedAt,
			" from ",
			Document.Code(metadata.commit),
		]),
});

const summaryPlugin = Document.Plugin.make<ReleaseMetadata>("summary", {
	scope: Document.History,
	at: Document.Body.pre,
	resolve: ({ releases: included }) => {
		calls.push("summary");

		return Document.Paragraph(`${included.length} releases.`);
	},
});

const changelog = Changelog.make<ReleaseMetadata>({
	sections: [
		Changelog.section("breaking", {
			title: "Breaking changes",
			select: (change) => change.metadata.breaking === true,
		}),
		Changelog.section("features", {
			title: "Features",
			select: (change) => change.metadata.kind === "added",
		}),
		Changelog.section("fixes", {
			title: "Fixes",
			select: (change) => change.metadata.kind === "fixed",
		}),
	],
	plugins: [commitPlugin, contributorsPlugin, summaryPlugin],
});

const cancel = Rule.replace("cancel-timeout-round-trip", {
	match: [renameTimeout, addRetryLimit],
	replacement: [],
});

const planFor = (rules: ReadonlyArray<Rule.Any>) => {
	const resolved = History.resolve(
		History.make({ versions: [v0, v100, v200], migrations: [initial, configure], rules }),
		{ from: "0.0.0", to: "2.0.0" },
	);

	if (Result.isFailure(resolved)) throw resolved.failure;

	return resolved.success;
};

const leveled = (level: number): Document.Document => ({
	_tag: "Document",
	kind: "release",
	children: [
		Document.Section("root", {
			title: "Root",
			children: [Document.Section("deep", { title: Document.Title("Deep", { level }) })],
		}),
	],
});

describe("scenario 12: drafts and annotated releases", () => {
	it("exports the same annotation factory from deltafold and deltafold/release", () => {
		expect(SubpathRelease.make).toBe(Release.make);
		expectTypeOf(SubpathRelease.make).toEqualTypeOf(Release.make);
	});

	it("keeps release metadata outside the version history", () => {
		const metadata = { commit: "aaa111" };
		const annotation = Release.make(v0, metadata);
		expect(annotation._tag).toBe("Release");
		expect(annotation.version).toBe(v0);
		expect(annotation.metadata).toBe(metadata);
		expect(v0).not.toHaveProperty("metadata");
		expectTypeOf(Release.make(v0, { channel: "beta" })).toEqualTypeOf<
			Release.Release<{ readonly channel: "beta" }>
		>();
	});

	it("renders releases without a metadata type when no plugin reads metadata", () => {
		const plain = Changelog.make();

		expect(Markdown.render(plain.release(widgets, Release.make(v101, {})))).toBe(
			"# 1.0.1\n\n## Changes\n\n- Escape header values.\n",
		);
	});

	it("keeps the metadata type that configured plugins read", () => {
		expect.assertions(0);
		// @ts-expect-error the plugins read ReleaseMetadata, which needs releasedAt and commit.
		changelog.release(widgets, Release.make(v101, {}));
	});

	it("renders a change that is not released yet", () => {
		expect(Markdown.render(changelog.change(retriesAdded))).toBe(
			"# Unreleased\n\n## Features\n\n- Add a retry limit option.\n",
		);
	});

	it("renders an annotated release with plugins at their anchors", () => {
		calls.length = 0;

		expect(Markdown.render(changelog.release(widgets, release100))).toBe(
			[
				"# 1.0.0",
				"",
				"Released 2026-06-01 from `bbb222`",
				"",
				"## Breaking changes",
				"",
				"- Rename the timeout configuration option to requestTimeout.",
				"",
				"## Features",
				"",
				"- Add a retry limit option.",
				"",
				"## Contributors",
				"",
				"- [Alice](https://example.com/alice)",
				"- Bob",
				"",
			].join("\n"),
		);
		expect(calls).toEqual(["contributors:1.0.0"]);
	});

	it("does not need metadata in history or names in metadata", () => {
		expect(v100).toEqual({
			_tag: "Version",
			id: "1.0.0",
			previous: v0,
			changes: [timeoutRenamed, retriesAdded],
		});
		expect(release100.version).toBe(v100);
		expect(widgets).toEqual({ _tag: "Package", name: "@acme/widgets", history });
	});
});

describe("scenarios 13 and 15: release history", () => {
	it("titles the history with the package name and keeps reverted changes", () => {
		calls.length = 0;
		const markdown = Markdown.render(changelog.history(widgets, { releases }));

		expect(markdown.split("\n").filter((line) => line.startsWith("#"))).toEqual([
			"# @acme/widgets",
			"## 2.0.0",
			"### Breaking changes",
			"### Fixes",
			"## 1.0.1",
			"### Fixes",
			"## 1.0.0",
			"### Breaking changes",
			"### Features",
			"### Contributors",
			"## 0.0.0",
		]);
		expect(markdown).toContain("- Rename the timeout configuration option to requestTimeout.");
		expect(markdown).toContain("- Restore the timeout configuration option.");
		expect(markdown).toContain("4 releases.");
		expect(calls).toEqual([
			"contributors:2.0.0",
			"contributors:1.0.1",
			"contributors:1.0.0",
			"contributors:0.0.0",
			"summary",
		]);
	});

	it("reports missing, duplicate, and unrelated release metadata", () => {
		const unrelated = Release.make(Version.make("9.9.9", { changes: [] }), release0.metadata);

		expect(thrown(() => changelog.history(widgets, { releases: [release100] }))).toMatchObject({
			_tag: "deltafold/ReleaseMetadataError",
			reason: "missing",
			message: expect.stringContaining(
				'Release metadata is missing for "0.0.0", "2.0.0", "1.0.1".',
			),
		});
		expect(
			thrown(() => changelog.history(widgets, { releases: [...releases, release100] })),
		).toMatchObject({
			_tag: "deltafold/ReleaseMetadataError",
			reason: "duplicate",
			message: 'Release metadata is supplied more than once for "1.0.0".',
		});
		expect(
			thrown(() => changelog.history(widgets, { releases: [...releases, unrelated] })),
		).toMatchObject({
			_tag: "deltafold/ReleaseMetadataError",
			reason: "unrelated",
			message:
				'Release metadata for "9.9.9" does not belong to the history of "@acme/widgets".',
		});
		expect(thrown(() => changelog.release(widgets, unrelated))).toMatchObject({
			_tag: "deltafold/ReleaseMetadataError",
			reason: "unrelated",
			message: expect.stringContaining("does not belong"),
		});
	});

	it("limits a history to selected versions", () => {
		const markdown = Markdown.render(
			changelog.history(widgets, {
				releases: [release100, release101],
				versions: [v100, v101],
			}),
		);

		expect(markdown.split("\n").filter((line) => line.startsWith("## "))).toEqual([
			"## 1.0.1",
			"## 1.0.0",
		]);
	});

	it("takes no package name in the changelog configuration", () => {
		// @ts-expect-error package identity comes from Package.make.
		Changelog.make({ name: "@acme/widgets" });

		expect(changelog).not.toHaveProperty("name");
	});
});

type Dated = { readonly date: string };
type Hashed = Dated & { readonly hash?: string };
type Variant =
	| { readonly kind: 1; readonly area?: string }
	| { readonly kind: 2; readonly count?: number };

const datePlugin = Document.Plugin.make<Dated>("date", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata.date),
});
const hashPlugin = Document.Plugin.make<Hashed>("hash", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata.hash?.trim() ?? "no hash"),
});
const optionalHashPlugin = Document.Plugin.make<{ readonly hash?: string }>("optional-hash", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) => Document.Paragraph(metadata.hash?.trim() ?? "no hash"),
});
const maybeHashPlugin = Document.Plugin.make<Hashed | undefined>("maybe-hash", {
	scope: Document.Release,
	at: Document.Title.post,
	resolve: ({ metadata }) =>
		Document.Paragraph(metadata?.hash?.trim() ?? metadata?.date ?? "empty"),
});
const forwardDraft = <D extends Change.Any>(draft: D): readonly [D, Document.Document] => [
	draft,
	Changelog.make().change(draft),
];
const forwardDrafts = <D extends ReadonlyArray<Change.Any>>(
	drafts: D,
): readonly [D, Document.Document] => [drafts, Changelog.make().change(drafts)];
const forwardDated = <D extends Change.Any | ReadonlyArray<Change.Any>>(
	drafts: D,
): readonly [D, Document.Document] => [drafts, Changelog.make<Dated>().change(drafts)];
const genericChangelog = <M extends Dated>(release: Release.Definition<M>) =>
	Changelog.make({ definitions: { release }, plugins: [datePlugin] });
const explicitGenericChangelog = <M extends Hashed>(release: Release.Definition<M>) =>
	Changelog.make<M>({ definitions: { release }, plugins: [hashPlugin] });

describe("changelog definitions", () => {
	const ConfigChange = Change.define<{ readonly area: string; readonly breaking: boolean }>();
	const ProjectRelease = Release.define<ReleaseMetadata>();
	const definitions = Definitions.make({ change: ConfigChange, release: ProjectRelease });
	const breaking = Changelog.section("breaking", {
		definitions,
		title: "Breaking changes",
		select: (change) => change.metadata.breaking,
	});
	const dropNode = ConfigChange.make("drop-node", { area: "cli", breaking: true })`Drop Node.`;
	const addFlag = ConfigChange.make("add-flag", { area: "cli", breaking: false })`Add a flag.`;
	const v1 = Version.make("1.0.0", { changes: [addFlag] });
	const v2 = Version.make("2.0.0", { previous: v1, changes: [dropNode, addFlag] });
	const tool = Package.make("@acme/tool", {
		history: History.make({ versions: [v1, v2], migrations: [] }),
	});

	it("types selectors, plugins, and annotations from the definitions", () => {
		const typed = Changelog.make({
			definitions,
			sections: [
				breaking,
				Changelog.section("cli", {
					definitions: { change: ConfigChange },
					title: "Command line",
					select: (change) => {
						expectTypeOf(change.metadata).toEqualTypeOf<{
							readonly area: string;
							readonly breaking: boolean;
						}>();

						return change.metadata.area === "cli";
					},
				}),
			],
			plugins: [commitPlugin],
		});

		expectTypeOf(typed).toEqualTypeOf<
			Changelog.Changelog<
				ReleaseMetadata,
				{ readonly area: string; readonly breaking: boolean }
			>
		>();
		expect(breaking).toEqual({
			_tag: "ChangelogSection",
			id: "breaking",
			title: "Breaking changes",
			select: expect.any(Function),
		});
		expect(
			Markdown.render(
				typed.release(
					tool,
					definitions.release.make(v2, { releasedAt: "2026-12-01", commit: "eee555" }),
				),
			),
		).toBe(
			[
				"# 2.0.0",
				"",
				"Released 2026-12-01 from `eee555`",
				"",
				"## Breaking changes",
				"",
				"- Drop Node.",
				"",
				"## Command line",
				"",
				"- Add a flag.",
				"",
			].join("\n"),
		);
	});

	it("treats plain objects like Definitions.make and accepts either factory alone", () => {
		const plain = { change: ConfigChange, release: ProjectRelease };
		const onlyChange = Changelog.make({ definitions: { change: ConfigChange } });
		const onlyRelease = Changelog.make({ definitions: { release: ProjectRelease } });

		expectTypeOf(Changelog.make({ definitions: plain })).toEqualTypeOf(
			Changelog.make({ definitions }),
		);
		expectTypeOf(onlyChange).toEqualTypeOf<
			Changelog.Changelog<unknown, { readonly area: string; readonly breaking: boolean }>
		>();
		expectTypeOf(onlyRelease).toEqualTypeOf<Changelog.Changelog<ReleaseMetadata>>();
		expectTypeOf(Changelog.make({ definitions: {} })).toEqualTypeOf(Changelog.make());
		expectTypeOf(
			Changelog.make({ definitions: { change: ConfigChange }, plugins: [commitPlugin] }),
		).toEqualTypeOf(Changelog.make({ definitions }));
	});

	it("accepts sections that read fields as unknown", () => {
		const untyped = Changelog.section("cli", {
			title: "Command line",
			select: (change) => {
				expectTypeOf(change.metadata.area).toEqualTypeOf<unknown>();

				return change.metadata.area === "cli";
			},
		});

		expect(
			Markdown.render(
				Changelog.make({ definitions, sections: [untyped] }).change([dropNode, addFlag]),
			),
		).toBe("# Unreleased\n\n## Command line\n\n- Drop Node.\n- Add a flag.\n");
	});

	it("rejects sections, plugins, and releases that do not fit the definitions", () => {
		const kind = Changelog.section("kind", {
			definitions: { change: Change.define<{ readonly kind: string }>() },
			title: "Kind",
			select: (change) => change.metadata.kind === "added",
		});
		const dated = Changelog.make({ definitions });
		const mismatched = {
			make: (version: Version.Version, metadata: { readonly date: string }) =>
				Release.make(version, { date: metadata.date.length }),
		};

		// @ts-expect-error the changelog's changes have no `kind`.
		Changelog.make({ definitions, sections: [kind] });
		// @ts-expect-error a typed section needs a changelog with matching definitions.
		Changelog.make({ sections: [kind] });
		const optional = Changelog.section("optional", {
			definitions: { change: Change.define<{ readonly area?: string }>() },
			title: "Optional",
			select: (change) => change.metadata.area?.trim() === "cli",
		});
		// @ts-expect-error optional fields need matching definitions too.
		Changelog.make({ sections: [optional] });
		// @ts-expect-error a release definition says nothing about changes.
		Changelog.make({ definitions: { release: ProjectRelease }, sections: [optional] });
		Changelog.make({ definitions, sections: [optional] });
		Changelog.make({
			definitions: { change: Change.define<Readonly<Record<string, number>>>() },
			// @ts-expect-error the changelog's fields are numbers.
			sections: [optional],
		});
		// @ts-expect-error a reused selector keeps the fields it reads.
		Changelog.section("copy", { title: "Copy", select: optional.select });
		Changelog.section("copy", { definitions, title: "Copy", select: optional.select });
		const literal = {
			_tag: "ChangelogSection",
			id: "literal",
			title: "Literal",
			select: ({ metadata }) => metadata.area?.trim() === "cli",
		} satisfies Changelog.SectionDefinition<{ readonly area?: string }>;
		// @ts-expect-error a section written as an object is checked like any other.
		Changelog.make({ sections: [literal] });
		Changelog.make({
			definitions: { release: Release.define<{ readonly releasedAt: string }>() },
			// @ts-expect-error the plugin also reads `commit`.
			plugins: [commitPlugin],
		});
		// @ts-expect-error the definition requires a commit.
		dated.release(tool, Release.make(v2, { releasedAt: "2026-12-01" }));
		// @ts-expect-error the factory takes a string date but releases a number.
		Changelog.make({ definitions: { release: mismatched } });
		// @ts-expect-error `releases` is not a definition.
		Changelog.make({ definitions: { change: ConfigChange, releases: ProjectRelease } });
		Changelog.section("missing", {
			definitions,
			title: "Missing",
			// @ts-expect-error the definition has no `nonexistent` field.
			select: (change) => change.metadata.nonexistent === true,
		});
		// @ts-expect-error the fallback returns the defined release metadata.
		Changelog.make({ definitions, missingMetadata: () => ({ releasedAt: 1, commit: "" }) });

		expect(dated.sections).toEqual([]);
	});

	it("checks unreleased changes against the definitions", () => {
		interface AreaMetadata {
			readonly area: string;
		}
		const plain = Change.make("plain")`No metadata.`;
		const area = Change.define<AreaMetadata>().make("area", { area: "cli" })`Area.`;
		const typed = Changelog.make({ definitions: { change: Change.define<AreaMetadata>() } });

		// @ts-expect-error the definition requires an area.
		typed.change(plain);
		// @ts-expect-error the definition requires an area.
		typed.change([area, plain]);

		expect(Markdown.render(typed.change([area, dropNode]))).toBe(
			"# Unreleased\n\n## Changes\n\n- Area.\n- Drop Node.\n",
		);
		expect(Markdown.render(Changelog.make().change([area, plain]))).toBe(
			"# Unreleased\n\n## Changes\n\n- Area.\n- No metadata.\n",
		);
	});

	it("checks named fields of metadata that also has an index signature", () => {
		interface Indexed extends Change.Metadata {
			readonly area: string;
			readonly team?: string;
		}
		const indexed = { change: Change.define<Indexed>() };
		const area = Changelog.section("area", {
			definitions: { change: Change.define<{ readonly area: string }>() },
			title: "Command line",
			select: (change) => change.metadata.area === "cli",
		});
		const team = Changelog.section("team", {
			definitions: indexed,
			title: "Tools",
			select: (change) => change.metadata.team?.trim() === "tools",
		});
		const typed = Changelog.make({ definitions: indexed, sections: [team, area] });

		// @ts-expect-error the definition requires an area.
		typed.change(Change.make("plain")`No metadata.`);
		const numeric = Change.make("numeric", { area: "cli", team: 2 })`Numeric.`;
		// @ts-expect-error `team` is a string.
		expect(() => typed.change([numeric])).toThrow(TypeError);
		// @ts-expect-error the changelog declares no `area` or `team`.
		Changelog.make({ sections: [team] });

		expect(
			Markdown.render(
				typed.change([indexed.change.make("area", { area: "cli", extra: 1 })`Area.`]),
			),
		).toBe("# Unreleased\n\n## Command line\n\n- Area.\n");
	});

	it("accepts a section that also covers historical variants", () => {
		type Current = { readonly kind: "current"; readonly area: string };
		type Legacy = { readonly kind: "legacy"; readonly severity: number };
		const current = { change: Change.define<Current>() };
		const historical = { change: Change.define<Current | Legacy>() };
		const cli = Changelog.section("cli", {
			definitions: historical,
			title: "Command line",
			select: ({ metadata }) =>
				metadata.kind === "current" ? metadata.area === "cli" : metadata.severity > 1,
		});
		const onlyCurrent = Changelog.section("current", {
			definitions: current,
			title: "Current",
			select: (change) => change.metadata.area === "cli",
		});
		const flag = current.change.make("flag", { kind: "current", area: "cli" })`Add a flag.`;

		// @ts-expect-error the section does not cover the legacy variant.
		Changelog.make({ definitions: historical, sections: [onlyCurrent] });

		expect(
			Markdown.render(Changelog.make({ definitions: current, sections: [cli] }).change(flag)),
		).toBe("# Unreleased\n\n## Command line\n\n- Add a flag.\n");
	});

	it("rejects dictionaries whose values conflict with an optional field", () => {
		const optional = { change: Change.define<{ readonly area?: string }>() };
		const area = Changelog.section("area", {
			definitions: optional,
			title: "Command line",
			select: ({ metadata }) => metadata.area?.trim() === "cli",
		});
		const typed = Changelog.make({ definitions: optional, sections: [area] });
		const numeric = Change.define<Readonly<Record<string, number>>>().make("numeric", {
			area: 2,
		})`Numeric.`;
		const text = Change.define<Readonly<Record<string, string>>>().make("text", {
			area: "cli",
		})`Text.`;
		const plain = Change.make("plain")`No metadata.`;

		// @ts-expect-error `area` is a string.
		expect(() => typed.change(numeric)).toThrow(TypeError);
		// @ts-expect-error `area` is a string.
		expect(() => typed.change([numeric])).toThrow(TypeError);
		// @ts-expect-error a valid change does not hide an invalid one.
		expect(() => typed.change([text, numeric])).toThrow(TypeError);
		expect(Markdown.render(typed.change([text, plain]))).toBe(
			"# Unreleased\n\n## Command line\n\n- Text.\n\n## Other changes\n\n- No metadata.\n",
		);
		expect(Markdown.render(Changelog.make().change([numeric, plain]))).toBe(
			"# Unreleased\n\n## Changes\n\n- Numeric.\n- No metadata.\n",
		);
	});

	it("checks every branch of a conditional draft", () => {
		const optional = { change: Change.define<{ readonly area?: string }>() };
		const typed = Changelog.make({
			definitions: optional,
			sections: [
				Changelog.section("area", {
					definitions: optional,
					title: "Command line",
					select: ({ metadata }) => metadata.area?.trim() === "cli",
				}),
			],
		});
		const numeric = Change.define<Readonly<Record<string, number>>>().make("numeric", {
			area: 2,
		})`Numeric.`;
		const text = Change.define<Readonly<Record<string, string>>>().make("text", {
			area: "cli",
		})`Text.`;
		// @ts-expect-error one branch has a numeric `area`.
		const single = (flag: boolean) => typed.change(flag ? numeric : text);
		// @ts-expect-error one branch has a numeric `area`.
		const list = (flag: boolean) => typed.change(flag ? [numeric] : [text]);

		expect(() => single(true)).toThrow(TypeError);
		expect(() => list(true)).toThrow(TypeError);
		expect(Markdown.render(single(false))).toContain("## Command line");
		expect(Markdown.render(list(false))).toContain("## Command line");
	});

	it("compares a dictionary with the variant that its discriminant selects", () => {
		const variants = { change: Change.define<Variant>(), release: Release.define<Variant>() };
		const area = Changelog.section("area", {
			definitions: variants,
			title: "Command line",
			select: ({ metadata }) => metadata.kind === 1 && metadata.area?.trim() === "cli",
		});
		const plugin = Document.Plugin.make<Variant>("area", {
			scope: Document.Release,
			at: Document.Title.post,
			resolve: ({ metadata }) =>
				Document.Paragraph(
					metadata.kind === 1 ? (metadata.area?.trim() ?? "none") : "count",
				),
		});
		const typed = Changelog.make({ definitions: variants, sections: [area] });
		const first: { readonly kind: 1 } & Readonly<Record<string, number>> = { kind: 1, area: 2 };
		const second: { readonly kind: 2 } & Readonly<Record<string, number>> = {
			kind: 2,
			count: 2,
		};
		const conflicting = Changelog.make({
			definitions: variants,
			plugins: [plugin],
			// @ts-expect-error `area` is a string in the first variant.
			missingMetadata: () => first,
		});
		const matching = Changelog.make({
			definitions: variants,
			plugins: [plugin],
			missingMetadata: () => second,
		});

		// @ts-expect-error `area` is a string in the first variant.
		expect(() => typed.change(Change.make("first", first)`First.`)).toThrow(TypeError);
		// @ts-expect-error `area` is a string in the first variant.
		expect(() => typed.change([Change.make("first", first)`First.`])).toThrow(TypeError);
		expect(Markdown.render(typed.change(Change.make("second", second)`Second.`))).toBe(
			"# Unreleased\n\n## Other changes\n\n- Second.\n",
		);
		expect(() => conflicting.history(tool, { releases: [] })).toThrow(TypeError);
		expect(Markdown.render(matching.history(tool, { releases: [], versions: [v1] }))).toContain(
			"count",
		);
	});

	it("checks object metadata of a plugin that also accepts undefined", () => {
		const undeclared = Changelog.make({
			definitions: { release: Release.define<Dated>() },
			// @ts-expect-error the definition declares no `hash`.
			plugins: [maybeHashPlugin],
			missingMetadata: () => ({ date: "today", hash: 2 }),
		});
		const declared = Changelog.make({
			definitions: { release: Release.define<Hashed | undefined>() },
			plugins: [maybeHashPlugin],
			missingMetadata: ({ version }) => (version === v1 ? { date: "today" } : undefined),
		});
		const empty = Release.make(v2, undefined);

		expect(() => undeclared.history(tool, { releases: [] })).toThrow(TypeError);
		expect(Markdown.render(declared.release(tool, empty))).toContain("empty");
		expect(Markdown.render(declared.history(tool, { releases: [], versions: [v1] }))).toContain(
			"today",
		);
	});

	it("forwards generic drafts to a changelog without a change definition", () => {
		const expected = Markdown.render(Changelog.make().change([dropNode]));

		expect(Markdown.render(forwardDraft(dropNode)[1])).toBe(expected);
		expect(Markdown.render(forwardDrafts([dropNode])[1])).toBe(expected);
		expect(Markdown.render(forwardDated([dropNode])[1])).toBe(expected);
	});

	it("requires the release definition to declare the optional fields a plugin reads", () => {
		const dated = { release: Release.define<Dated>() };
		const hashed = { release: Release.define<Hashed>() };
		const values: Readonly<Record<string, number>> = { hash: 2 };
		const undeclared = Changelog.make({
			definitions: dated,
			// @ts-expect-error the definition declares no `hash`.
			plugins: [datePlugin, hashPlugin],
			missingMetadata: () => ({ date: "today", hash: 2 }),
		});
		const conflicting = Changelog.make({
			definitions: { release: Release.define<{ readonly hash?: string }>() },
			plugins: [optionalHashPlugin],
			// @ts-expect-error `hash` is a string.
			missingMetadata: () => values,
		});
		const declared = Changelog.make({
			definitions: hashed,
			plugins: [datePlugin, hashPlugin],
			missingMetadata: ({ version }) => ({ date: version.id }),
		});
		const release = hashed.release.make(v2, { date: "today", hash: "abc" });

		expect(() => undeclared.history(tool, { releases: [] })).toThrow(TypeError);
		expect(() => conflicting.history(tool, { releases: [] })).toThrow(TypeError);
		expect(Markdown.render(declared.history(tool, { releases: [release] }))).toBe(
			"# @acme/tool\n\n## 2.0.0\n\ntoday\n\nabc\n\n### Changes\n\n- Drop Node.\n- Add a flag.\n\n## 1.0.0\n\n1.0.0\n\nno hash\n\n### Changes\n\n- Add a flag.\n",
		);
	});

	it("leaves plugins unchecked against optional fields without inferred definitions", () => {
		const release = Release.make(v1, { date: "today" });
		const expected = "# 1.0.0\n\ntoday\n\nno hash\n\n## Changes\n\n- Add a flag.\n";

		for (const legacy of [
			Changelog.make<Dated>({ plugins: [datePlugin, hashPlugin] }),
			Changelog.make<Dated>({
				definitions: { release: Release.define<Dated>() },
				plugins: [datePlugin, hashPlugin],
			}),
		]) {
			expect(Markdown.render(legacy.release(tool, release))).toBe(expected);
		}
	});

	it("infers release metadata inside generic functions", () => {
		const release = Release.define<Hashed>();

		expect(genericChangelog(release).plugins).toEqual([datePlugin]);
		expect(explicitGenericChangelog(release).plugins).toEqual([hashPlugin]);
		expectTypeOf(genericChangelog(release)).toEqualTypeOf<Changelog.Changelog<Hashed>>();
	});

	it("covers metadata that changed over time with a wider definition", () => {
		type Legacy = { readonly severity: "major" | "minor" };
		type Current = { readonly breaking: boolean };
		const legacy = Version.make("0.9.0", {
			changes: [Change.make("legacy", { severity: "major" })`Drop the old format.`],
		});
		const current = Version.make("1.0.0", { previous: legacy, changes: [dropNode, addFlag] });
		const historical = { change: Change.define<Legacy | Current>() };
		const evolved = Changelog.make({
			definitions: historical,
			sections: [
				Changelog.section("breaking", {
					definitions: historical,
					title: "Breaking changes",
					select: ({ metadata }) =>
						"severity" in metadata ? metadata.severity === "major" : metadata.breaking,
				}),
			],
			missingMetadata: () => ({}),
		});
		const pkg = Package.make("@acme/tool", {
			history: History.make({ versions: [legacy, current], migrations: [] }),
		});

		expect(Markdown.render(evolved.history(pkg, { releases: [] }))).toBe(
			[
				"# @acme/tool",
				"",
				"## 1.0.0",
				"",
				"### Breaking changes",
				"",
				"- Drop Node.",
				"",
				"### Other changes",
				"",
				"- Add a flag.",
				"",
				"## 0.9.0",
				"",
				"### Breaking changes",
				"",
				"- Drop the old format.",
				"",
			].join("\n"),
		);
	});
});

const releasedLines = (document: Document.Document) =>
	Markdown.render(document)
		.split("\n")
		.filter((line) => line.startsWith("Released "));

describe("missing release metadata", () => {
	const annotated: Array<string> = [];
	const mixed = Changelog.make<ReleaseMetadata>({
		plugins: [commitPlugin],
		missingMetadata: ({ package: pkg, version }) => {
			annotated.push(`${pkg.name}@${version.id}`);

			return version.id === "2.0.0" ? undefined : { releasedAt: "unknown", commit: "none" };
		},
	});

	it("supplies metadata only for included versions without an annotation", () => {
		annotated.length = 0;

		expect(
			releasedLines(mixed.history(widgets, { releases: [release200, release100] })),
		).toEqual([
			"Released 2026-11-06 from `ddd444`",
			"Released unknown from `none`",
			"Released 2026-06-01 from `bbb222`",
			"Released unknown from `none`",
		]);
		expect(annotated).toEqual(["@acme/widgets@0.0.0", "@acme/widgets@1.0.1"]);

		annotated.length = 0;

		expect(releasedLines(mixed.history(widgets, { releases: [], versions: [v100] }))).toEqual([
			"Released unknown from `none`",
		]);
		expect(annotated).toEqual(["@acme/widgets@1.0.0"]);
	});

	it("still reports versions that the consumer leaves out", () => {
		expect(thrown(() => mixed.history(widgets, { releases: [release0] }))).toMatchObject({
			_tag: "deltafold/ReleaseMetadataError",
			reason: "missing",
			versions: ["2.0.0"],
		});
	});

	it("still reports duplicate and unrelated records, and unknown versions", () => {
		const foreign = Version.make("9.9.9", { changes: [] });
		const unrelated = Release.make(foreign, release0.metadata);
		annotated.length = 0;

		expect(
			thrown(() => mixed.history(widgets, { releases: [release200, release200] })),
		).toMatchObject({ reason: "duplicate", versions: ["2.0.0"] });
		expect(
			thrown(() => mixed.history(widgets, { releases: [release200, unrelated] })),
		).toMatchObject({ reason: "unrelated", versions: ["9.9.9"] });
		expect(
			thrown(() => mixed.history(widgets, { releases: [], versions: [foreign] })),
		).toMatchObject({ reason: "missing", versions: ["9.9.9"] });
		expect(annotated).toEqual([]);
	});

	it("renders the package's own version when a filter passes another one with its id", () => {
		const own = Version.make("1.0.0", { changes: [securityFixed] });
		const other = Version.make("1.0.0", { changes: [retriesAdded] });
		const pkg = Package.make("@acme/own", {
			history: History.make({ versions: [own], migrations: [] }),
		});
		const received: Array<Version.Version> = [];
		const filtered = Changelog.make({
			missingMetadata: ({ version }) => {
				received.push(version);

				return {};
			},
		});
		const expected = "# @acme/own\n\n## 1.0.0\n\n### Changes\n\n- Escape header values.\n";

		expect(Markdown.render(filtered.history(pkg, { releases: [], versions: [other] }))).toBe(
			expected,
		);
		expect(received).toHaveLength(1);
		expect(received[0]).toBe(own);
		expect(
			Markdown.render(
				filtered.history(pkg, { releases: [Release.make(own, {})], versions: [other] }),
			),
		).toBe(expected);
	});

	it("keeps an explicit annotation whose metadata is undefined", () => {
		const seen: Array<string | undefined> = [];
		const observed = Changelog.make<string | undefined>({
			missingMetadata: () => "fallback",
			plugins: [
				Document.Plugin.make("seen", {
					scope: Document.Release,
					at: Document.Body.post,
					resolve: ({ metadata }) => {
						seen.push(metadata);

						return null;
					},
				}),
			],
		});

		observed.history(widgets, {
			releases: [Release.make(v101, undefined)],
			versions: [v101, v100],
		});
		expect(seen).toEqual([undefined, "fallback"]);
	});
});

describe("scenario 13: resolved guides", () => {
	it("renders every instruction when nothing is optimized", () => {
		expect(Markdown.render(changelog.upgrade(planFor([]), { package: widgets }))).toBe(
			[
				"# Upgrade @acme/widgets from 0.0.0 to 2.0.0",
				"",
				"## 0.0.0 to 1.0.0",
				"",
				"Rename the timeout option.",
				"",
				"## 1.0.0 to 2.0.0",
				"",
				"Shared context for version 2.",
				"",
				"Add a retry limit. Start with 3.",
				"",
				"Restore the timeout option.",
				"",
			].join("\n"),
		);
	});

	it("omits cancelled instructions while the history keeps their changes", () => {
		const optimized = planFor([cancel]);
		const markdown = Markdown.render(changelog.upgrade(optimized, { explain: true }));

		expect(markdown).toBe(
			[
				"# Upgrade from 0.0.0 to 2.0.0",
				"",
				"## 1.0.0 to 2.0.0",
				"",
				"Shared context for version 2.",
				"",
				"Restore the timeout option.",
				"",
				"## Omitted instructions",
				"",
				'- Rule "cancel-timeout-round-trip" cancelled: In config, rename "timeout" to "requestTimeout"; In config, add "retries".',
				'- Rules removed every action of migration "0.0.0-to-1.0.0".',
				"",
			].join("\n"),
		);
		expect(Markdown.render(changelog.history(widgets, { releases }))).toContain(
			"Rename the timeout configuration option to requestTimeout.",
		);
	});

	it("renders an empty plan as a valid guide", () => {
		const resolved = History.resolve(history, { from: "1.0.0", to: "1.0.1" });

		if (Result.isFailure(resolved)) throw resolved.failure;

		expect(Markdown.render(changelog.upgrade(resolved.success))).toBe(
			"# Upgrade from 1.0.0 to 1.0.1\n\nNo migration work is needed.\n",
		);
	});

	it("renders the same guide for a runtime-coverage plan", () => {
		const plan = planFor([]);

		expect(Markdown.render(changelog.upgrade(Plan.withRuntimeCoverage(plan)))).toBe(
			Markdown.render(changelog.upgrade(plan)),
		);
	});
});

describe("scenario 14: document structure and escaping", () => {
	it("builds nodes with constructors and pipeable transformations", () => {
		const title = Document.Title("Contributors").pipe(Document.withLevel(3));
		const section = Document.Section("contributors").pipe(
			Document.withTitle("Contributors"),
			Document.append(Document.List([Document.Text("Alice")])),
		);

		expect(title.level).toBe(3);
		expect(Document.Title("Contributors", { level: 3 }).level).toBe(3);
		expect(
			Markdown.render({
				_tag: "Document",
				kind: "release",
				children: [Document.Section("root", { title: "Root", children: [section] })],
			}),
		).toBe("# Root\n\n## Contributors\n\n- Alice\n");
	});

	it("treats explicit levels as absolute and rejects unsupported ones", () => {
		expect(Markdown.render(leveled(4))).toBe("# Root\n\n#### Deep\n");
		expect(thrown(() => Markdown.render(leveled(7)))).toMatchObject({
			_tag: "deltafold/DocumentError",
			reason: "heading-level",
			message: expect.stringContaining("levels range from 1 to 6"),
		});
	});

	it("scopes section identifiers to their release", () => {
		const duplicate = Document.Plugin.make<ReleaseMetadata>("duplicate", {
			scope: Document.Release,
			at: Document.Body.post,
			resolve: () => Document.Section("fixed", { title: "More fixes" }),
		});
		const strict = Changelog.make<ReleaseMetadata>({
			sections: [
				Changelog.section("fixed", {
					title: "Fixes",
					select: (change) => change.metadata.kind === "fixed",
				}),
			],
			plugins: [duplicate],
		});

		expect(thrown(() => Markdown.render(strict.release(widgets, release101)))).toMatchObject({
			_tag: "deltafold/DocumentError",
			reason: "duplicate-section",
			message: 'Section "fixed" appears more than once in release "1.0.1".',
		});
		const lenient = Changelog.make<ReleaseMetadata>({
			sections: [
				Changelog.section("fixes", {
					title: "Fixes",
					select: (change) => change.metadata.kind === "fixed",
				}),
			],
		});
		expect(() => Markdown.render(lenient.history(widgets, { releases }))).not.toThrow();
	});

	it("escapes content in Markdown and HTML", () => {
		const tricky = Change.make("tricky", {
			kind: "fixed",
		})`Use *literal* <b>tags</b> & [brackets]`;
		const document = changelog.change(tricky);

		expect(Markdown.render(document)).toBe(
			"# Unreleased\n\n## Fixes\n\n- Use \\*literal\\* \\<b>tags\\</b> & \\[brackets]\n",
		);
		expect(Html.render(document)).toBe(
			"<h1>Unreleased</h1>\n<h2>Fixes</h2>\n<ul>\n<li>Use *literal* &#x3C;b>tags&#x3C;/b> &#x26; [brackets]</li>\n</ul>",
		);
	});

	it("drops link URLs with unsafe schemes and keeps relative ones", () => {
		const links: Document.Document = {
			_tag: "Document",
			kind: "release",
			children: [
				Document.Paragraph([
					Document.Link("unsafe", "javascript:alert(1)"),
					" ",
					Document.Link("relative", "../guide.md"),
					" ",
					Document.Link("mail", "mailto:team@example.com"),
				]),
			],
		};

		expect(Html.render(links)).toBe(
			'<p><a href="">unsafe</a> <a href="../guide.md">relative</a> <a href="mailto:team@example.com">mail</a></p>',
		);
		expect(Markdown.render(links)).not.toContain("javascript:");
	});

	it("escapes link query strings once in each format", () => {
		const query: Document.Document = {
			_tag: "Document",
			kind: "release",
			children: [
				Document.Paragraph([Document.Link("query", "https://example.com/?a=1&b=2")]),
			],
		};

		expect(Html.render(query)).toBe(
			'<p><a href="https://example.com/?a=1&#x26;b=2">query</a></p>',
		);
		expect(Markdown.render(query)).toBe("[query](https://example.com/?a=1\\&b=2)\n");
	});

	it("inserts plugin content at each anchor in configuration order", () => {
		const note = (id: string, at: Document.Anchor) =>
			Document.Plugin.make<ReleaseMetadata>(id, {
				scope: Document.Release,
				at,
				resolve: () => Document.Paragraph(id),
			});
		const ordered = Changelog.make<ReleaseMetadata>({
			plugins: [
				note("first-body", Document.Body.pre),
				note("second-body", Document.Body.pre),
				note("first-title", Document.Title.pre),
				note("second-title", Document.Title.pre),
			],
		});

		expect(Markdown.render(ordered.release(widgets, release101))).toBe(
			"first-title\n\nsecond-title\n\n# 1.0.1\n\nfirst-body\n\nsecond-body\n\n## Changes\n\n- Escape header values.\n",
		);
	});

	it("keeps generated section identifiers apart from declared ones", () => {
		const named = Version.make("package", { changes: [] });
		const pkg = Package.make("@acme/named", {
			history: History.make({ versions: [named], migrations: [] }),
		});

		expect(() =>
			Markdown.render(
				changelog.history(pkg, {
					releases: [Release.make(named, release101.metadata)],
				}),
			),
		).not.toThrow();
		expect(thrown(() => Document.Section("deltafold/package"))).toMatchObject({
			_tag: "deltafold/DocumentError",
			reason: "reserved-id",
			message: expect.stringContaining('reserved "deltafold/" prefix'),
		});
	});

	it("renders versions and migrations whose identifiers use the reserved prefix", () => {
		const prefixed = Version.make("deltafold/v1", { changes: [securityFixed] });
		const pkg = Package.make("@acme/prefixed", {
			history: History.make({ versions: [prefixed], migrations: [] }),
		});

		expect(Markdown.render(Changelog.make().release(pkg, Release.make(prefixed, {})))).toBe(
			"# deltafold/v1\n\n## Changes\n\n- Escape header values.\n",
		);
	});

	it("keeps a reverted step apart from a migration named like its revert", () => {
		const root = Version.make("root", { changes: [] });
		const middle = Version.make("middle", { previous: root, changes: [] });
		const leaf = Version.make("leaf", { previous: middle, changes: [] });
		const sibling = Version.make("sibling", { previous: root, changes: [] });
		const crossing = History.make({
			versions: [root, middle, leaf, sibling],
			migrations: [
				Migration.withRevert(
					Migration.make("m", { from: middle, to: leaf })`${renameTimeout}`,
				)`Restore the timeout option.`,
				Migration.make("m/revert", { from: middle, to: sibling })`${addRetryLimit}`,
			],
		});
		const resolved = History.resolve(crossing, { from: "leaf", to: "sibling" });

		if (Result.isFailure(resolved)) throw resolved.failure;

		expect(resolved.success.steps.map((step) => [step.migration.id, step.direction])).toEqual([
			["m", "revert"],
			["m/revert", "forward"],
		]);
		expect(() => Markdown.render(changelog.upgrade(resolved.success))).not.toThrow();
	});

	it("renders nested sections, lists, and links in HTML", () => {
		expect(Html.render(changelog.release(widgets, release100))).toBe(
			[
				"<h1>1.0.0</h1>",
				"<p>Released 2026-06-01 from <code>bbb222</code></p>",
				"<h2>Breaking changes</h2>",
				"<ul>",
				"<li>Rename the timeout configuration option to requestTimeout.</li>",
				"</ul>",
				"<h2>Features</h2>",
				"<ul>",
				"<li>Add a retry limit option.</li>",
				"</ul>",
				"<h2>Contributors</h2>",
				"<ul>",
				'<li><a href="https://example.com/alice">Alice</a></li>',
				"<li>Bob</li>",
				"</ul>",
			].join("\n"),
		);
	});
});
