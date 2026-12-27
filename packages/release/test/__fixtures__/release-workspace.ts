import type { Analysis, AnalyzeOptions } from "../../src/features/analysis/index.ts";

const manifest = (name: string) =>
	JSON.stringify({ name, version: "1.0.0", type: "module", types: "./index.d.ts" });

/** The declarations of the published packages that analysis recognizes. */
const installed = {
	"node_modules/deltafold/package.json": manifest("deltafold"),
	"node_modules/deltafold/index.d.ts": `
export * as Change from "./change.js";
export * as Package from "./package.js";
export * as Release from "./release.js";
export * as Version from "./version.js";
`,
	"node_modules/deltafold/change.d.ts": `
export type Change<M> = { readonly _tag: "Change"; readonly id: string; readonly metadata: M };
export type Describe<M> = (strings: TemplateStringsArray, ...values: ReadonlyArray<string | number>) => Change<M>;
export type Definition<M> = {
	readonly make: (id: string, metadata: M, relations?: { readonly reverts?: ReadonlyArray<Change<any>> }) => Describe<M>;
};
export declare function make(id: string): Describe<{}>;
export declare function make<const M extends object>(id: string, metadata: M, relations?: { readonly reverts?: ReadonlyArray<Change<any>> }): Describe<M>;
export declare const define: <M extends object>() => Definition<M>;
`,
	"node_modules/deltafold/package.d.ts": `
export type Package<N extends string = string> = { readonly _tag: "Package"; readonly name: N };
export declare const make: <const N extends string>(name: N, options: object) => Package<N>;
`,
	"node_modules/deltafold/version.d.ts": `
export type Version = { readonly _tag: "Version"; readonly id: string };
export declare const make: (id: string, options: { readonly previous?: Version; readonly changes: ReadonlyArray<object> }) => Version;
`,
	"node_modules/deltafold/release.d.ts": `
import type { Version } from "./version.js";
export type Release<M> = { readonly _tag: "Release"; readonly version: Version; readonly metadata: M };
export declare const make: <const M>(version: Version, metadata: M) => Release<M>;
`,
	"node_modules/@deltafold/release/package.json": manifest("@deltafold/release"),
	"node_modules/@deltafold/release/index.d.ts": `
export * as ReleaseChange from "./change.js";
export * as ReleaseDraft from "./draft.js";
`,
	"node_modules/@deltafold/release/change.d.ts": `
import { Change } from "deltafold";
export type Metadata = { readonly bump: "major" | "minor" | "patch" };
export declare const define: <Extra extends object = {}>() => Change.Definition<Extra & Metadata>;
export declare const make: Change.Definition<Metadata>["make"];
`,
	"node_modules/@deltafold/release/draft.d.ts": `
export type ReleaseDraft = { readonly _tag: "ReleaseDraft"; readonly packages: ReadonlyArray<object> };
export declare const make: (group: object, input: { readonly packages: ReadonlyArray<object> }) => ReleaseDraft;
`,
};

/** A release group of two packages, with a change factory and a helper. */
const base = {
	"tsconfig.json": JSON.stringify({
		compilerOptions: {
			module: "preserve",
			strict: true,
			resolveJsonModule: true,
			allowImportingTsExtensions: true,
			noEmit: true,
		},
	}),
	"package.json": JSON.stringify({ name: "acme" }),
	".deltafold/change.ts": `import { ReleaseChange } from "@deltafold/release";

export const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();
`,
	".deltafold/release.ts": `export const group = {};\n`,
	"docs/links.ts": `export const guide = "docs/guide.md";\n`,
	"packages/widgets/package.json": JSON.stringify({ name: "@acme/widgets" }),
	"packages/widgets/.deltafold/package.ts": `import { Package } from "deltafold";

export const widgets = Package.make("@acme/widgets", {});
`,
	"packages/react/package.json": JSON.stringify({ name: "@acme/react" }),
	"packages/react/.deltafold/package.ts": `import { Package } from "deltafold";
import manifest from "../package.json" with { type: "json" };

export const react = Package.make(manifest.name, {});
`,
};

export const packages: AnalyzeOptions["packages"] = [
	{ name: "@acme/widgets", directory: "packages/widgets" },
	{ name: "@acme/react", directory: "packages/react" },
];

export type Files = Readonly<Record<string, string>>;

const linkPrefix = "link:";

/** The text that stands for a link to another file of the workspace. */
export const linkTo = (path: string) => `${linkPrefix}${path}`;

export const linkTargetOf = (text: string) =>
	text.startsWith(linkPrefix) ? text.slice(linkPrefix.length) : undefined;

/**
 * A package in `packages/deltafold`, which `node_modules` links to. Its index has everything
 * that the installed package has, unless `files` gives another one.
 */
export const linkPackage = (files: Files): Files => {
	const own: Files = {
		"packages/deltafold/index.js": "export {};\n",
		"packages/deltafold/index.d.ts": 'export * from "../../node_modules/genuine/index.js";\n',
		...files,
	};

	return {
		...own,
		...Object.fromEntries(
			Object.entries(installed).flatMap(([path, text]) =>
				path.startsWith("node_modules/deltafold/")
					? [[path.replace("deltafold", "genuine"), text]]
					: [],
			),
		),
		...Object.fromEntries(
			Object.keys(own).flatMap((path) =>
				path.startsWith("packages/deltafold/")
					? [[path.replace("packages", "node_modules"), linkTo(path)]]
					: [],
			),
		),
	};
};

/** Every file of the base workspace, with more files on top. */
export const workspaceFiles = (files: Files): Files => ({ ...installed, ...base, ...files });

/** The parts of an analysis that explain what it could not accept. */
export const problems = ({ issues, uncertain }: Analysis) => ({
	issues: issues.map(({ location, reason }) => [
		reason,
		`${location.path}:${location.span?.start.line}:${location.span?.start.column}`,
	]),
	uncertain,
});

/** A root draft with these package entries. `body` holds more imports and declarations. */
export const draft = (
	entries: string,
	body = "",
) => `import { ReleaseDraft } from "@deltafold/release";
import { react } from "../../packages/react/.deltafold/package.ts";
import { widgets } from "../../packages/widgets/.deltafold/package.ts";
import { ProjectChange } from "../change.ts";
import { group } from "../release.ts";
${body}
export const next = ReleaseDraft.make(group, { packages: [${entries}] });
`;

export const change = (id: string) =>
	`ProjectChange.make("${id}", { bump: "patch", area: "docs" })\`Text.\``;
