import { Effect } from "effect";

import {
	Annotate,
	File,
	ReleaseChange,
	ReleaseDraft,
	ReleaseFiles,
	ReleaseGroup,
	ReleasePlan,
	ReleaseStep,
	Replace,
	SemVerStrategy,
} from "@deltafold/release";
import type { DependencyMetadata, StepFailed } from "@deltafold/release";
import { Definitions, History, Package, Release, Version } from "deltafold";

type Equals<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;
const check = <T extends true>(checked?: T) => checked;

const packageAt = <const N extends string>(name: N) =>
	Package.make(name, {
		history: History.make({
			versions: [Version.make("1.5.2", { changes: [] })],
			migrations: [],
		}),
	});
const widgets = packageAt("@acme/widgets");
const adapter = packageAt("@acme/adapter");

const change = ReleaseChange.define<{ readonly area: "api" | "docs" }>();
type ReleaseMetadata = DependencyMetadata & {
	readonly channel: "stable" | "beta";
	readonly highlights: ReadonlyArray<string>;
};
const definitions = Definitions.make({ change, release: Release.define<ReleaseMetadata>() });
const versioning = {
	strategy: SemVerStrategy.make({ definitions, bump: ({ metadata }) => metadata.bump }),
};
const base = { packages: [widgets, adapter], definitions, versioning } as const;

const highlights = Annotate.metadata(
	({ changes, metadata }) => {
		check<Equals<(typeof changes)[number]["metadata"]["area"], "api" | "docs">>();
		check<Equals<typeof metadata.channel, "stable" | "beta" | undefined>>();
		check<Equals<typeof metadata.dependencies, DependencyMetadata["dependencies"]>>();
		return { highlights: changes.map(({ id }) => id) };
	},
	{ definitions },
);
const license = File.create({ path: "./LICENSE", content: "MIT\n" });

export const group = ReleaseGroup.make("widgets", {
	...base,
	steps: [
		license,
		File.rename({
			files: "blog/next.md",
			to: ({ releases }) => `blog/${releases.map(({ version }) => version).join("-")}.md`,
		}),
		Annotate.metadata({ channel: "stable" }),
		Annotate.metadata(() => Effect.succeed({ channel: "beta" } as const), { override: true }),
		ReleaseStep.each(
			highlights,
			license,
			Replace.since(),
			Replace.content({
				files: "./README.md",
				match: "@next",
				with: ({ version }) => version,
			}),
			File.create({
				path: ({ version }) => `./notes/${version}.md`,
				content: ({ changes, files }) =>
					Effect.map(files.read("./NOTES.md"), (notes) => {
						const area = changes[0]?.metadata.area;
						check<Equals<typeof area, unknown>>();
						return `${notes ?? ""}${String(area)}`;
					}),
			}),
		),
		ReleaseStep.for(widgets, highlights, Replace.since({ files: "../internal/src/**/*.ts" })),
		File.transform({
			package: widgets,
			definitions,
			files: ["docs/**/*.md"],
			exclude: ["docs/old/**"],
			transform: ({ path, content, version, changes }) => {
				check<Equals<(typeof changes)[number]["metadata"]["area"], "api" | "docs">>();

				if (path.endsWith("/index.md")) return undefined;

				return path.endsWith(".mdx")
					? { path: path.replace("next", version) }
					: content.replace("next", version);
			},
		}),
		Replace.since({ package: widgets }),
	],
});

// Steps leave the inference of drafts and plans as it is.
const draft = ReleaseDraft.make(group, {
	packages: [
		{ package: widgets, changes: [change.make("fix", { bump: "patch", area: "api" })`Fix.`] },
	],
});
export const result = ReleasePlan.calculate(draft);

export const staged = Effect.gen(function* () {
	const plan = yield* Effect.fromResult(ReleasePlan.calculate(draft));
	const { changes, metadata, notices } = yield* ReleaseFiles.stage(plan, {
		snapshot: { reads: new Map(), globs: [] },
	});
	const own = metadata.get("@acme/widgets");
	check<Equals<NonNullable<typeof own>["channel"], "stable" | "beta" | undefined>>();
	const severity: "info" | undefined = notices[0]?.severity;

	return [changes[0]?.before?.path, changes[0]?.after.content, severity];
}).pipe(
	Effect.catchTag("@deltafold/release/StepFailed", (error: StepFailed) =>
		Effect.succeed([error.step.step, error.reason, error.message]),
	),
);

// Without a release definition, fields can have any name and read as unknown.
export const open = ReleaseGroup.make("open", {
	...base,
	definitions: { change },
	steps: [
		Annotate.metadata({ anything: 1 }),
		ReleaseStep.each(
			Annotate.metadata(({ metadata }) => {
				check<Equals<typeof metadata.anything, unknown>>();
				return {
					doubled: typeof metadata.anything === "number" ? metadata.anything * 2 : 0,
				};
			}),
		),
	],
});

// A copied config checks its steps against the new definitions. Without steps, any will do.
const plain = ReleaseGroup.make("plain", base);
const numeric = Definitions.make({ change, release: Release.define<{ channel: number }>() });
export const copied = [
	ReleaseGroup.make("copy", { ...group.config }),
	ReleaseGroup.make("copy", { ...plain.config, definitions: numeric }),
	ReleaseGroup.make("copy", { ...plain.config, definitions: numeric, steps: [license] }),
];

// Mutable array fields accept what a callback returns.
const mutable = Definitions.make({
	change,
	release: Release.define<{ channel?: "stable" | "beta"; highlights?: Array<string> }>(),
});
export const arrays = ReleaseGroup.make("arrays", {
	...base,
	definitions: mutable,
	versioning: { strategy: SemVerStrategy.make({ definitions: mutable, bump: () => "patch" }) },
	steps: [
		ReleaseStep.each(
			Annotate.metadata(({ metadata }) => ({ highlights: [metadata.channel ?? "none"] }), {
				definitions: mutable,
			}),
		),
	],
});

// A step can add a frozen array, so nobody gets to change it, not even through a mutable field.
export const frozen = ReleaseStep.each(
	Annotate.metadata({ highlights: Object.freeze(["a"]) }),
	File.create({
		path: "./a.md",
		definitions: mutable,
		content: ({ metadata }) => {
			check<Equals<typeof metadata.highlights, ReadonlyArray<string> | undefined>>();

			// @ts-expect-error the array is read-only.
			return String(metadata.highlights?.push("b"));
		},
	}),
);
export const readStaged = (release: ReleaseFiles.Staged<{ highlights: Array<string> }>) =>
	// @ts-expect-error the array is read-only.
	release.metadata.get("@acme/widgets")?.highlights?.push("b");

// The generated records keep their type when a definition gives the field another one.
const reserved = Definitions.make({ change, release: Release.define<{ dependencies: string }>() });
export const generated = File.create({
	path: "./a.md",
	definitions: reserved,
	content: ({ metadata }) => {
		check<Equals<typeof metadata.dependencies, DependencyMetadata["dependencies"]>>();

		return metadata.dependencies?.[0]?.version ?? "none";
	},
});

declare const needsService: Effect.Effect<{ channel: string }, never, "Service">;

export const wrong = [
	// @ts-expect-error the copied steps add a channel of another type.
	ReleaseGroup.make("a", { ...group.config, definitions: numeric }),
	ReleaseGroup.make("a", {
		...base,
		// @ts-expect-error one known field does not allow an unknown one.
		steps: [ReleaseStep.each(Annotate.metadata({ channel: "stable", extra: "oops" }))],
	}),
	// @ts-expect-error a callback cannot return a Promise.
	Annotate.metadata(() => Promise.resolve({ channel: "stable" })),
	// @ts-expect-error a callback's Effect cannot need services.
	Annotate.metadata(() => needsService),
	// @ts-expect-error a callback for one package cannot return a Promise either.
	Annotate.metadata(() => Promise.resolve({ channel: "stable" }), { package: widgets }),
	// @ts-expect-error the channel is not in the release definition.
	ReleaseGroup.make("a", { ...base, steps: [Annotate.metadata({ channel: "nightly" })] }),
	ReleaseGroup.make("a", {
		...base,
		// @ts-expect-error a callback adds a field of the wrong type.
		steps: [ReleaseStep.each(Annotate.metadata(() => ({ highlights: 1 })))],
	}),
	// @ts-expect-error the release definition has no such field.
	ReleaseGroup.make("a", { ...base, steps: [Annotate.metadata({ chanel: "beta" })] }),
	// @ts-expect-error planning generates dependencies.
	ReleaseGroup.make("a", { ...base, steps: [Annotate.metadata({ dependencies: [] })] }),
	// @ts-expect-error the step reads a package, so it needs a scope.
	ReleaseGroup.make("a", { ...base, steps: [highlights] }),
	// @ts-expect-error an unscoped replacement has no version.
	ReleaseGroup.make("a", { ...base, steps: [Replace.since()] }),
	ReleaseGroup.make("a", {
		...base,
		definitions: { change },
		// @ts-expect-error the step reads metadata that this group does not define.
		steps: [ReleaseStep.each(highlights)],
	}),
	ReleaseGroup.make("a", {
		...base,
		// @ts-expect-error an unscoped step has no version.
		steps: [File.create({ path: "a.md", content: ({ version }) => String(version) })],
	}),
];
// @ts-expect-error scopes do not nest.
ReleaseStep.each(ReleaseStep.for(widgets, license));
// @ts-expect-error a step in a scope cannot name a package.
ReleaseStep.for(widgets, Replace.since({ package: adapter }));
// @ts-expect-error a callback cannot return a Promise.
File.create({ path: "./a.md", content: () => Promise.resolve("text") });
// @ts-expect-error a callback's Effect cannot need services.
// oxlint-disable-next-line effecttsgo/missing-effect-context -- the missing service is the subject of this check
File.create({ path: "./a.md", content: () => Effect.map(Requirement, String) });
declare const Requirement: Effect.Effect<string, never, "Service">;
