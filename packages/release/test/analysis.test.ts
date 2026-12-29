import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { expect, layer } from "@effect/vitest";
import type { Scope } from "effect";
import { Effect, FileSystem } from "effect";

import { TypeScriptNode } from "@deltafold/typescript/node";
import * as GenConfig from "../src/configs/gen.ts";
import { analyze } from "../src/features/analysis/index.ts";
import type { AnalysisResult, AnalyzeOptions } from "../src/features/analysis/index.ts";

const compilerTimeout = 20_000;

const fixture = (
	files: Readonly<Record<string, string>>,
): Effect.Effect<string, never, Scope.Scope | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = (yield* fs.makeTempDirectoryScoped({
			prefix: "deltafold-release-analysis-",
		})).replaceAll("\\", "/");

		for (const [relativePath, contents] of Object.entries(files)) {
			const target = `${root}/${relativePath}`;
			yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
			yield* fs.writeFileString(target, contents);
		}

		return root;
	}).pipe(Effect.orDie);

const runAnalysis = (files: Readonly<Record<string, string>>, options: AnalyzeOptions = {}) =>
	Effect.gen(function* () {
		const root = yield* fixture(files);
		const result: AnalysisResult = yield* analyze(options).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each integration test scopes its own temporary root
			Effect.provide(TypeScriptNode.layer({ root })),
		);

		return { root, result };
	});

const baseDefinitions = {
	".deltafold/definitions.ts": [
		'import { Definitions, Release } from "deltafold";',
		'import { ReleaseChange } from "@deltafold/release";',
		"",
		'export const ProjectChange = ReleaseChange.define<{ readonly area: "api" | "docs" }>();',
		"export const ProjectRelease = Release.define<{ readonly channel: string }>();",
		"export const definitions = Definitions.make({ change: ProjectChange, release: ProjectRelease });",
		"",
	].join("\n"),
};

const widgetsPackageFiles = {
	"packages/widgets/.deltafold/package.ts": [
		'import { History, Package } from "deltafold";',
		'import { version as baseline } from "./versions/1.2.0.ts";',
		'import { versions } from "./versions/index.ts";',
		"",
		'export const widgets = Package.make("@acme/widgets", {',
		"\thistory: History.make({ versions: [baseline, ...versions], migrations: [] }),",
		"});",
		"",
	].join("\n"),
	"packages/widgets/.deltafold/versions/1.2.0.ts": [
		'import { Version } from "deltafold";',
		"",
		'export const version = Version.make("1.2.0", { changes: [] });',
		"",
	].join("\n"),
	"packages/widgets/.deltafold/versions/1.5.0.ts": [
		'import { Version } from "deltafold";',
		'import { ProjectChange, ProjectRelease as Rel } from "../../../../.deltafold/definitions.ts";',
		'import { version as previous } from "./1.2.0.ts";',
		"",
		'export const prior = ProjectChange.make("prior-fix", { bump: "patch", area: "api" })`Prior.`;',
		'export const version = Version.make("1.5.0", { previous, changes: [prior] });',
		'export const release = Rel.make(version, { channel: "stable" });',
		"",
	].join("\n"),
	"packages/widgets/.deltafold/versions/index.ts": [
		GenConfig.header,
		'import { release as r1_5_0, version as v1_5_0 } from "./1.5.0.ts";',
		"",
		"export const versions = [v1_5_0] as const;",
		"export const releases = [r1_5_0] as const;",
		"",
	].join("\n"),
};

const reactPackageFiles = {
	"packages/react/.deltafold/package.ts": [
		'import { History, Package } from "deltafold";',
		'import { version as baseline } from "./versions/1.2.0.ts";',
		'import { versions } from "./versions/index.ts";',
		"",
		'export const react = Package.make("@acme/react", {',
		"\thistory: History.make({ versions: [baseline, ...versions], migrations: [] }),",
		"});",
		"",
	].join("\n"),
	"packages/react/.deltafold/versions/1.2.0.ts": [
		'import { Version } from "deltafold";',
		"",
		'export const version = Version.make("1.2.0", { changes: [] });',
		"",
	].join("\n"),
	"packages/react/.deltafold/versions/index.ts": [
		GenConfig.header,
		"",
		"export const versions = [] as const;",
		"",
	].join("\n"),
};

const configuredPackages = [
	{
		name: "@acme/widgets",
		versionsDir: "packages/widgets/.deltafold/versions",
		module: "packages/widgets/.deltafold/package.ts",
	},
	{
		name: "@acme/react",
		versionsDir: "packages/react/.deltafold/versions",
		module: "packages/react/.deltafold/package.ts",
	},
] as const;

layer(NodeFileSystem.layer)("release source analysis integration", (it) => {
	it.effect(
		"analyzes a normal release with shared changes, inline changes, helpers, aliased imports, and baseline/annotated versions",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					...reactPackageFiles,
					"docs/links.ts": 'export const retryDocs = "https://example.com/retries";\n',
					".deltafold/changes/retries.ts": [
						'import { retryDocs } from "../../docs/links.ts";',
						'import { ProjectChange as Changes } from "../definitions.ts";',
						"",
						'export const retries = Changes.make("add-retries", { bump: "minor", area: "api" })`',
						"\tAdd retry support. See ${retryDocs}.",
						"`;",
						"",
					].join("\n"),
					".deltafold/changes/headers.ts": [
						'import { definitions } from "../definitions.ts";',
						"",
						'export default definitions.change.make("fix-headers", { bump: "patch", area: "api" })`',
						"\tEscape header values.",
						"`;",
						"",
					].join("\n"),
					".deltafold/drafts/release.ts": [
						'import { ReleaseDraft as Draft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { ProjectChange } from "../definitions.ts";',
						'import headers from "../changes/headers.ts";',
						'import { retries as retryChange } from "../changes/retries.ts";',
						'import { react as reactPkg } from "../../packages/react/.deltafold/package.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export default Draft.make(group, {",
						"\tpackages: [",
						"\t\t{",
						"\t\t\tpackage: widgets,",
						"\t\t\tchanges: [",
						"\t\t\t\tretryChange,",
						"\t\t\t\theaders,",
						'\t\t\t\tProjectChange.make("inline-note", { bump: "patch", area: "docs" })`',
						"\t\t\t\t\tClarify docs.",
						"\t\t\t\t`,",
						"\t\t\t],",
						"\t\t},",
						"\t\t{ package: reactPkg, changes: [headers] },",
						"\t],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, {
					packages: configuredPackages,
				});

				expect(result.diagnostics).toEqual([]);
				expect(result.definitions.map((d) => d.path)).toEqual([
					".deltafold/definitions.ts",
				]);

				// Pending files preserve text, IDs, spans, bindings, and durable helper import targets.
				const retriesFile = result.pendingFiles.find(
					(file) => file.path === ".deltafold/changes/retries.ts",
				);
				expect(retriesFile?.valid).toBe(true);
				expect(retriesFile?.changes).toHaveLength(1);
				expect(retriesFile?.changes[0]).toMatchObject({
					id: "add-retries",
					exportName: "retries",
					localName: "retries",
					relocatable: true,
					factory: {
						kind: "change",
						localName: "Changes",
						origin: {
							kind: "defined",
							path: ".deltafold/definitions.ts",
							exportName: "ProjectChange",
						},
					},
					span: { start: { line: 4, column: 1 } },
				});
				expect(retriesFile?.changes[0]?.referencedImports.map((imp) => imp.target)).toEqual(
					[
						{
							kind: "relative",
							specifier: "../definitions.ts",
							resolvedPath: ".deltafold/definitions.ts",
						},
						{
							kind: "relative",
							specifier: "../../docs/links.ts",
							resolvedPath: "docs/links.ts",
						},
					],
				);
				// Durable helper file is never opened or read.
				expect(result.snapshot.reads.has("docs/links.ts")).toBe(false);

				// Draft supports default export, aliased imports, standalone + inline changes, and shared changes.
				expect(result.draftFiles).toHaveLength(1);
				const draft = result.draftFiles[0]?.drafts[0];
				expect(draft?.exportName).toBe("default");
				expect(draft?.valid).toBe(true);
				expect(draft?.packages.map((entry) => entry.packageName)).toEqual([
					"@acme/widgets",
					"@acme/react",
				]);
				expect(draft?.packages[0]?.changes.map((ref) => ref.kind)).toEqual([
					"standalone",
					"standalone",
					"inline",
				]);
				expect(
					draft?.packages[0]?.changes[2]?.kind === "inline"
						? draft.packages[0].changes[2].change.id
						: undefined,
				).toBe("inline-note");

				// Shared change usage tracked across both packages.
				const headersUsage = result.usages.find(
					(usage) => usage.changeId === "fix-headers",
				);
				expect(headersUsage?.references.map((ref) => ref.packageName)).toEqual([
					"@acme/widgets",
					"@acme/react",
				]);

				// Both root pending files are fully consumed and proposed for removal.
				expect(result.removals).toEqual([
					{
						path: ".deltafold/changes/headers.ts",
						action: "remove",
						changeIds: ["fix-headers"],
					},
					{
						path: ".deltafold/changes/retries.ts",
						action: "remove",
						changeIds: ["add-retries"],
					},
				]);

				// Per-package managed indexes and version/release entries including baseline without annotation.
				const widgetsHistory = result.packages.find((pkg) => pkg.name === "@acme/widgets");
				expect(widgetsHistory?.registration?.exportName).toBe("widgets");
				expect(widgetsHistory?.index?.valid).toBe(true);
				expect(widgetsHistory?.index?.versions.map((v) => v.modulePath)).toEqual([
					"packages/widgets/.deltafold/versions/1.5.0.ts",
				]);
				expect(widgetsHistory?.index?.releases.map((r) => r.modulePath)).toEqual([
					"packages/widgets/.deltafold/versions/1.5.0.ts",
				]);
				const baselineVersion = widgetsHistory?.versions.find(
					(mod) => mod.path === "packages/widgets/.deltafold/versions/1.2.0.ts",
				);
				expect(baselineVersion?.valid).toBe(true);
				expect(baselineVersion?.version?.id).toBe("1.2.0");
				expect(baselineVersion?.version?.previous).toBeUndefined();
				expect(baselineVersion?.release).toBeUndefined();

				const annotatedVersion = widgetsHistory?.versions.find(
					(mod) => mod.path === "packages/widgets/.deltafold/versions/1.5.0.ts",
				);
				expect(annotatedVersion?.valid).toBe(true);
				expect(annotatedVersion?.version?.id).toBe("1.5.0");
				expect(annotatedVersion?.version?.changes).toHaveLength(1);
				expect(annotatedVersion?.release?.exportName).toBe("release");
				expect(annotatedVersion?.release?.factory.origin).toEqual({
					kind: "defined",
					path: ".deltafold/definitions.ts",
					exportName: "ProjectRelease",
				});
			}),
		compilerTimeout,
	);

	it.effect(
		"preserves a pending file on partial consumption until every change in it is consumed",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/batch.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						"",
						'export const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`',
						"\tAdd retries.",
						"`;",
						'export const timeout = ProjectChange.make("rename-timeout", { bump: "major", area: "api" })`',
						"\tRename timeout.",
						"`;",
						"",
					].join("\n"),
					".deltafold/drafts/partial.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { retries } from "../changes/batch.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const partial = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [retries] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });
				expect(result.diagnostics).toEqual([]);
				expect(result.removals).toEqual([
					{
						path: ".deltafold/changes/batch.ts",
						action: "keep",
						reasons: ["unconsumed-changes"],
						unconsumedChangeIds: ["rename-timeout"],
						remainingDrafts: [],
					},
				]);
			}),
		compilerTimeout,
	);

	it.effect(
		"tracks competing drafts and keeps pending files needed by remaining drafts",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					...reactPackageFiles,
					".deltafold/changes/retries.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`Retries.`;',
						"",
					].join("\n"),
					".deltafold/changes/shared.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const shared = ProjectChange.make("shared-fix", { bump: "patch", area: "api" })`Shared.`;',
						"",
					].join("\n"),
					".deltafold/drafts/v2.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { retries } from "../changes/retries.ts";',
						'import { shared } from "../changes/shared.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const v2 = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [retries, shared] }],",
						"});",
						"",
					].join("\n"),
					".deltafold/drafts/next.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { shared as sharedForReact } from "../changes/shared.ts";',
						'import { react } from "../../packages/react/.deltafold/package.ts";',
						"",
						"export const next = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: react, changes: [sharedForReact] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, {
					packages: configuredPackages,
					consumingDrafts: [".deltafold/drafts/v2.ts"],
				});
				expect(result.diagnostics).toEqual([]);
				expect(result.removals).toEqual([
					{
						path: ".deltafold/changes/retries.ts",
						action: "remove",
						changeIds: ["add-retries"],
					},
					{
						path: ".deltafold/changes/shared.ts",
						action: "keep",
						reasons: ["referenced-by-remaining-draft"],
						unconsumedChangeIds: [],
						remainingDrafts: [".deltafold/drafts/next.ts"],
					},
				]);
				const sharedUsage = result.usages.find((usage) => usage.changeId === "shared-fix");
				expect(
					sharedUsage?.references.map((ref) => [
						ref.draftPath,
						ref.packageName,
						ref.consumed,
					]),
				).toEqual([
					[".deltafold/drafts/next.ts", "@acme/react", false],
					[".deltafold/drafts/v2.ts", "@acme/widgets", true],
				]);
			}),
		compilerTimeout,
	);

	it.effect(
		"detects duplicate package and change assignments with exact spans",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/retries.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`Retries.`;',
						"",
					].join("\n"),
					".deltafold/drafts/dups.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { retries, retries as retriesAlias } from "../changes/retries.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const dups = ReleaseDraft.make(group, {",
						"\tpackages: [",
						"\t\t{ package: widgets, changes: [retries, retriesAlias] },",
						"\t\t{ package: widgets, changes: [] },",
						"\t],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });
				expect(
					result.diagnostics.map((d) => ({
						reason: d.reason,
						path: d.location?.path,
						line: d.location?.span?.start.line,
						relatedLine: d.related?.[0]?.location.span?.start.line,
					})),
				).toEqual([
					{
						reason: "DuplicateChangeAssignment",
						path: ".deltafold/drafts/dups.ts",
						line: 8,
						relatedLine: 8,
					},
					{
						reason: "DuplicatePackageAssignment",
						path: ".deltafold/drafts/dups.ts",
						line: 9,
						relatedLine: 8,
					},
				]);
				// Invalid draft preserves the pending file.
				expect(result.removals[0]).toMatchObject({
					path: ".deltafold/changes/retries.ts",
					action: "keep",
				});
			}),
		compilerTimeout,
	);

	it.effect(
		"reports unsupported syntax, unsafe moves, and invalid indexes with locations and preserves uncertain inputs",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					"packages/widgets/.deltafold/versions/index.ts": [
						"// hand-edited index",
						'export const versions = ["bad"];',
						"",
					].join("\n"),
					".deltafold/changes/unsafe.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'import "./other.ts";',
						'const id = "dyn";',
						'export const bad = ProjectChange.make(id, { bump: "patch", area: "api" })`Dynamic ${import.meta.url}.`;',
						"",
					].join("\n"),
					".deltafold/changes/other.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const other = ProjectChange.make("other-id", { bump: "patch", area: "api" })`Other.`;',
						"",
					].join("\n"),
					".deltafold/drafts/ambiguous.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { other } from "../changes/other.ts";',
						"",
						"const dynamic = [other];",
						"export const draft = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [...dynamic] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, {
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "packages/widgets/.deltafold/versions",
						},
					],
				});

				const reasons = new Set(result.diagnostics.map((d) => d.reason));
				expect(reasons.has("UnsafeRelocation")).toBe(true);
				expect(reasons.has("UnsupportedSyntax")).toBe(true);
				expect(reasons.has("InvalidVersionIndex")).toBe(true);

				for (const diagnostic of result.diagnostics) {
					expect(diagnostic.location?.path).toBeDefined();
				}

				// Both pending files are kept because one is unsafe and the draft importing the other is uncertain.
				expect(result.removals.every((proposal) => proposal.action === "keep")).toBe(true);
			}),
		compilerTimeout,
	);

	it.effect(
		"excludes package-local pending files and ensures arbitrary external files cannot trigger a search or veto",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/retries.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`Retries.`;',
						"",
					].join("\n"),
					// Package-local pending file MUST be ignored.
					"packages/widgets/.deltafold/changes/local-only.ts": [
						'import { ProjectChange } from "../../../.deltafold/definitions.ts";',
						'export const localOnly = ProjectChange.make("local-only", { bump: "patch", area: "api" })`Local.`;',
						"",
					].join("\n"),
					// Arbitrary external consumer importing the root pending file MUST NOT be scanned or veto removal.
					"src/external-consumer.ts": [
						'import { retries } from "../.deltafold/changes/retries.ts";',
						"export const copy = retries;",
						"",
					].join("\n"),
					".deltafold/drafts/release.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { retries } from "../changes/retries.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const release = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [retries] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });

				expect(result.diagnostics).toEqual([]);
				expect(result.pendingFiles.map((file) => file.path)).toEqual([
					".deltafold/changes/retries.ts",
				]);
				expect(result.removals).toEqual([
					{
						path: ".deltafold/changes/retries.ts",
						action: "remove",
						changeIds: ["add-retries"],
					},
				]);
				expect(
					result.snapshot.reads.has("packages/widgets/.deltafold/changes/local-only.ts"),
				).toBe(false);
				expect(result.snapshot.reads.has("src/external-consumer.ts")).toBe(false);
			}),
		compilerTimeout,
	);

	it.effect(
		"reports unmanaged package-local pending imports in drafts and warns when an already-opened non-draft file imports a pending change",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					"packages/widgets/.deltafold/package.ts": [
						'import { History, Package } from "deltafold";',
						'import { retries } from "../../../.deltafold/changes/retries.ts";',
						'import { version as baseline } from "./versions/1.2.0.ts";',
						'import { versions } from "./versions/index.ts";',
						"",
						"void retries;",
						'export const widgets = Package.make("@acme/widgets", {',
						"\thistory: History.make({ versions: [baseline, ...versions], migrations: [] }),",
						"});",
						"",
					].join("\n"),
					"packages/widgets/.deltafold/versions/1.2.0.ts":
						'import { Version } from "deltafold";\nexport const version = Version.make("1.2.0", { changes: [] });\n',
					"packages/widgets/.deltafold/versions/index.ts": `${GenConfig.header}\n\nexport const versions = [] as const;\n`,
					".deltafold/changes/retries.ts":
						'import { ProjectChange } from "../definitions.ts";\nexport const retries = ProjectChange.make("add-retries", { bump: "minor", area: "api" })`Retries.`;\n',
					"packages/widgets/.deltafold/changes/local-only.ts":
						'import { ProjectChange } from "../../../.deltafold/definitions.ts";\nexport const localOnly = ProjectChange.make("local-only", { bump: "patch", area: "api" })`Local.`;\n',
					".deltafold/drafts/release.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { localOnly } from "../../packages/widgets/.deltafold/changes/local-only.ts";',
						'import { retries } from "../changes/retries.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const release = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [retries, localOnly] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });

				expect(
					result.diagnostics.find((d) => d.reason === "UnmanagedPendingImport"),
				).toMatchObject({
					severity: "error",
					location: { path: ".deltafold/drafts/release.ts" },
				});
				expect(
					result.diagnostics.find((d) => d.reason === "NonDraftPendingReference"),
				).toMatchObject({
					severity: "warning",
					location: { path: "packages/widgets/.deltafold/package.ts" },
				});
				// Package-local pending file was never opened or added to removals.
				expect(
					result.snapshot.reads.has("packages/widgets/.deltafold/changes/local-only.ts"),
				).toBe(false);
				expect(result.removals.map((proposal) => proposal.path)).toEqual([
					".deltafold/changes/retries.ts",
				]);
			}),
		compilerTimeout,
	);

	it.effect(
		"preserves pending files on duplicate change IDs, pending-to-pending imports, and syntax errors in remaining drafts",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/a.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const a = ProjectChange.make("dup-id", { bump: "patch", area: "api" })`First.`;',
						"",
					].join("\n"),
					".deltafold/changes/b.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'import { a } from "./a.ts";',
						'export const b = ProjectChange.make("dup-id", { bump: "patch", area: "api" }, { reverts: [a] })`Second.`;',
						"",
					].join("\n"),
					".deltafold/changes/clean.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const clean = ProjectChange.make("clean-id", { bump: "minor", area: "api" })`Clean.`;',
						"",
					].join("\n"),
					".deltafold/drafts/active.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { a } from "../changes/a.ts";',
						'import { b } from "../changes/b.ts";',
						'import { clean } from "../changes/clean.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"const active = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [a, b, clean] }],",
						"});",
						"export default active;",
						"",
					].join("\n"),
					".deltafold/drafts/broken.ts":
						"export const broken = ReleaseDraft.make(group, {\n",
				};

				const { result } = yield* runAnalysis(files, {
					packages: [configuredPackages[0]],
					consumingDrafts: [".deltafold/drafts/active.ts"],
				});

				const reasons = new Set(result.diagnostics.map((d) => d.reason));
				expect(reasons.has("DuplicateChangeId")).toBe(true);
				expect(reasons.has("UnsafeRelocation")).toBe(true);
				expect(reasons.has("SyntaxError")).toBe(true);

				// Every pending file is kept because of duplicate IDs, pending-to-pending import,
				// and the unparseable remaining draft.
				expect(result.removals.every((proposal) => proposal.action === "keep")).toBe(true);
				const cleanRemoval = result.removals.find(
					(proposal) => proposal.path === ".deltafold/changes/clean.ts",
				);
				expect(cleanRemoval).toMatchObject({
					action: "keep",
					remainingDrafts: [".deltafold/drafts/broken.ts"],
				});
			}),
		compilerTimeout,
	);
});
