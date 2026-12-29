import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { expect, layer } from "@effect/vitest";
import type { Scope } from "effect";
import { Effect, FileSystem, Layer } from "effect";

import { TypeScript } from "@deltafold/typescript";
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
				// Package-local pending file was never opened or added to removals, and the
				// consuming draft's UnmanagedPendingImport error keeps retries.ts.
				expect(
					result.snapshot.reads.has("packages/widgets/.deltafold/changes/local-only.ts"),
				).toBe(false);
				expect(result.draftFiles[0]?.valid).toBe(false);
				expect(result.draftFiles[0]?.drafts[0]?.valid).toBe(false);
				expect(result.removals).toEqual([
					{
						path: ".deltafold/changes/retries.ts",
						action: "keep",
						reasons: ["uncertain-draft"],
						unconsumedChangeIds: [],
						remainingDrafts: [],
					},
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

	it.effect(
		"retains pending dependencies of retained pending files, type-only remaining draft imports, and case-insensitive imports",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/a.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const a = ProjectChange.make("change-a", { bump: "minor", area: "api" })`A.`;',
						"",
					].join("\n"),
					".deltafold/changes/b.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'import { a } from "./a.ts";',
						'export const b = ProjectChange.make("change-b", { bump: "patch", area: "api" }, { reverts: [a] })`B.`;',
						"",
					].join("\n"),
					".deltafold/changes/typed.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const typed = ProjectChange.make("change-typed", { bump: "patch", area: "api" })`Typed.`;',
						"",
					].join("\n"),
					".deltafold/changes/fix.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const fix = ProjectChange.make("change-fix", { bump: "patch", area: "api" })`Fix.`;',
						"",
					].join("\n"),
					".deltafold/drafts/selected.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { a } from "../changes/a.ts";',
						'import { fix } from "../changes/fix.ts";',
						'import { typed } from "../changes/typed.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const selected = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [a, typed, fix] }],",
						"});",
						"",
					].join("\n"),
					".deltafold/drafts/remaining.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { b } from "../changes/b.ts";',
						'import { fix } from "../changes/Fix.ts";',
						'import type { typed } from "../changes/typed.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"type KeptType = typeof typed;",
						"export const remaining = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [b, fix] }],",
						"});",
						"",
					].join("\n"),
				};

				const root = yield* fixture(files);
				const caseInsensitive = Layer.effect(
					TypeScript.Workspace,
					Effect.map(TypeScript.Workspace, (workspace) => ({
						...workspace,
						canonical: (absolutePath: string) => absolutePath.toLowerCase(),
					})),
				).pipe(Layer.provide(TypeScriptNode.layer({ root })));
				const result = yield* analyze({
					packages: [configuredPackages[0]],
					consumingDrafts: [".deltafold/drafts/selected.ts"],
				}).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide -- each integration test scopes its own temporary root
					Effect.provide(caseInsensitive),
				);

				expect(
					result.removals.find((r) => r.path === ".deltafold/changes/a.ts"),
				).toMatchObject({
					action: "keep",
					reasons: expect.arrayContaining(["referenced-by-retained-pending"]),
				});
				expect(
					result.removals.find((r) => r.path === ".deltafold/changes/b.ts"),
				).toMatchObject({
					action: "keep",
					reasons: expect.arrayContaining([
						"unsafe-relocation",
						"referenced-by-remaining-draft",
					]),
				});
				expect(
					result.removals.find((r) => r.path === ".deltafold/changes/typed.ts"),
				).toMatchObject({
					action: "keep",
					reasons: expect.arrayContaining(["referenced-by-remaining-draft"]),
					remainingDrafts: [".deltafold/drafts/remaining.ts"],
				});
				expect(
					result.removals.find((r) => r.path === ".deltafold/changes/fix.ts"),
				).toMatchObject({
					action: "keep",
					reasons: expect.arrayContaining(["referenced-by-remaining-draft"]),
					remainingDrafts: [".deltafold/drafts/remaining.ts"],
				});
			}),
		compilerTimeout,
	);

	it.effect(
		"rejects type-only change values, conflicting pending exports, and draft-local relocation dependencies",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/next.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const next = ProjectChange.make("next-id", { bump: "patch", area: "api" })`Next.`;',
						"",
					].join("\n"),
					".deltafold/changes/conflict.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const fix = ProjectChange.make("fix-one", { bump: "patch", area: "api" })`One.`;',
						'export const fix = ProjectChange.make("fix-two", { bump: "patch", area: "api" })`Two.`;',
						"",
					].join("\n"),
					".deltafold/changes/reverted.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const reverted = ProjectChange.make("reverted-id", { bump: "minor", area: "api" })`Rev.`;',
						"",
					].join("\n"),
					".deltafold/drafts/bad.ts": [
						'import { Change } from "deltafold";',
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { fix } from "../changes/conflict.ts";',
						'import type { next } from "../changes/next.ts";',
						'import { reverted } from "../changes/reverted.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						'const area = "api";',
						'const localRevert = Change.make("local-revert", { area }, { reverts: [reverted] })`Revert ${area}.`;',
						"export const bad = ReleaseDraft.make(group, {",
						"\tpackages: [",
						"\t\t{",
						"\t\t\tpackage: widgets,",
						"\t\t\tchanges: [",
						"\t\t\t\tnext,",
						"\t\t\t\tfix,",
						"\t\t\t\treverted,",
						"\t\t\t\tlocalRevert,",
						'\t\t\t\tChange.make("inline-local", { area })`Inline ${area}.`,',
						"\t\t\t],",
						"\t\t},",
						"\t],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });

				expect(result.draftFiles[0]?.valid).toBe(false);
				expect(result.draftFiles[0]?.drafts[0]?.valid).toBe(false);
				expect(
					result.diagnostics.some(
						(d) =>
							d.location?.path === ".deltafold/drafts/bad.ts" &&
							d.message.includes("type-only"),
					),
				).toBe(true);
				expect(
					result.diagnostics.some(
						(d) =>
							d.location?.path === ".deltafold/changes/conflict.ts" &&
							d.message.includes('Export "fix" is declared more than once'),
					),
				).toBe(true);
				expect(
					result.diagnostics.filter(
						(d) =>
							d.reason === "UnsafeRelocation" &&
							d.location?.path === ".deltafold/drafts/bad.ts",
					).length,
				).toBeGreaterThanOrEqual(3);

				const inlineSelection = result.draftFiles[0]?.drafts[0]?.packages[0]?.changes.find(
					(ref) => ref.kind === "inline" && ref.change.id === "inline-local",
				);
				expect(
					inlineSelection?.kind === "inline" ? inlineSelection.change.relocatable : true,
				).toBe(false);
				expect(result.removals.every((proposal) => proposal.action === "keep")).toBe(true);
			}),
		compilerTimeout,
	);

	it.effect(
		"preserves package export identity across shared modules, missing export names, and aliased package imports",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					"packages/shared.ts": [
						'import { History, Package } from "deltafold";',
						'export const widgets = Package.make("@acme/widgets", { history: History.make({ versions: [], migrations: [] }) });',
						'export const other = Package.make("@acme/other", { history: History.make({ versions: [], migrations: [] }) });',
						"",
					].join("\n"),
					".deltafold/changes/fix.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const fix = ProjectChange.make("fix-id", { bump: "patch", area: "api" })`Fix.`;',
						"",
					].join("\n"),
					".deltafold/drafts/wrong-export.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { fix } from "../changes/fix.ts";',
						'import { other } from "../../packages/shared.ts";',
						"",
						"export const wrongExport = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: other, changes: [fix] }],",
						"});",
						"",
					].join("\n"),
				};

				// 1. Selecting an unconfigured export (`other`) from a module that registers `widgets`
				//    must report UnknownPackageBinding and keep `fix.ts`.
				const first = yield* runAnalysis(files, {
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "packages/widgets/.deltafold/versions",
							module: "packages/shared.ts",
							exportName: "widgets",
						},
					],
				});
				expect(
					first.result.draftFiles[0]?.drafts[0]?.packages[0]?.packageName,
				).toBeUndefined();
				expect(
					first.result.diagnostics.some(
						(d) =>
							d.reason === "UnknownPackageBinding" &&
							d.location?.path === ".deltafold/drafts/wrong-export.ts",
					),
				).toBe(true);
				expect(first.result.removals[0]).toMatchObject({ action: "keep" });

				// 2. Configuring a missing `exportName` reports UnknownPackageBinding instead of
				//    silently substituting the first export.
				const missingExport = yield* runAnalysis(files, {
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "packages/widgets/.deltafold/versions",
							module: "packages/shared.ts",
							exportName: "nonexistent",
						},
					],
				});
				expect(missingExport.result.packages[0]?.registration).toBeUndefined();
				expect(
					missingExport.result.diagnostics.some(
						(d) =>
							d.reason === "UnknownPackageBinding" &&
							d.location?.path === "packages/shared.ts",
					),
				).toBe(true);

				// 3. Aliased external package imports detect duplicates without a configured module lookup.
				const aliased = yield* runAnalysis(
					{
						...baseDefinitions,
						".deltafold/changes/fix.ts": files[".deltafold/changes/fix.ts"],
						".deltafold/drafts/aliased.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { widgets, widgets as w } from "@acme/widgets/delta";',
							'import { group } from "../deltafold.config.ts";',
							'import { fix } from "../changes/fix.ts";',
							"",
							"export const aliased = ReleaseDraft.make(group, {",
							"\tpackages: [widgets, { package: w, changes: [fix] }],",
							"});",
							"",
						].join("\n"),
					},
					{},
				);
				expect(
					aliased.result.diagnostics.some(
						(d) => d.reason === "DuplicatePackageAssignment",
					),
				).toBe(true);
				expect(aliased.result.removals[0]).toMatchObject({ action: "keep" });
			}),
		compilerTimeout,
	);

	it.effect(
		"diagnoses spread change arrays in version modules and mismatched release entries in managed indexes",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					"packages/widgets/.deltafold/versions/1.0.0.ts": [
						'import { Version } from "deltafold";',
						'import { ProjectChange } from "../../../../.deltafold/definitions.ts";',
						"",
						'const change = ProjectChange.make("c1", { bump: "patch", area: "api" })`C1.`;',
						"const cs = [change];",
						'export const version = Version.make("1.0.0", { changes: [...cs] });',
						"",
					].join("\n"),
					"packages/widgets/.deltafold/versions/index.ts": [
						GenConfig.header,
						'import { version as v } from "./1.0.0.ts";',
						"",
						"export const versions = [v] as const;",
						"export const releases = [v] as const;",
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

				const history = result.packages[0];
				expect(history?.versions[0]?.valid).toBe(false);
				expect(history?.index?.valid).toBe(false);
				expect(
					result.diagnostics.some(
						(d) =>
							d.reason === "InvalidVersionModule" &&
							d.location?.path === "packages/widgets/.deltafold/versions/1.0.0.ts",
					),
				).toBe(true);
				expect(
					result.diagnostics.some(
						(d) =>
							d.reason === "InvalidVersionIndex" &&
							d.location?.path === "packages/widgets/.deltafold/versions/index.ts",
					),
				).toBe(true);
			}),
		compilerTimeout,
	);

	it.effect(
		"retains pending targets when a pending file or selected draft has a syntax error",
		() =>
			Effect.gen(function* () {
				// 1. Remaining draft selects syntax-broken pending B that imports A.
				const brokenPending = yield* runAnalysis(
					{
						...baseDefinitions,
						...widgetsPackageFiles,
						".deltafold/changes/a.ts": [
							'import { ProjectChange } from "../definitions.ts";',
							'export const a = ProjectChange.make("change-a", { bump: "minor", area: "api" })`A.`;',
							"",
						].join("\n"),
						".deltafold/changes/b.ts": [
							'import { ProjectChange } from "../definitions.ts";',
							'import { a } from "./a.ts";',
							'export const b = ProjectChange.make("change-b", { bump: "patch", area: "api" }, { reverts: [a] })`unfinished',
						].join("\n"),
						".deltafold/drafts/selected.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { group } from "../deltafold.config.ts";',
							'import { a } from "../changes/a.ts";',
							'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
							"",
							"export const selected = ReleaseDraft.make(group, {",
							"\tpackages: [{ package: widgets, changes: [a] }],",
							"});",
							"",
						].join("\n"),
						".deltafold/drafts/remaining.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { group } from "../deltafold.config.ts";',
							'import { b } from "../changes/b.ts";',
							'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
							"",
							"export const remaining = ReleaseDraft.make(group, {",
							"\tpackages: [{ package: widgets, changes: [b] }],",
							"});",
							"",
						].join("\n"),
					},
					{
						packages: [configuredPackages[0]],
						consumingDrafts: [".deltafold/drafts/selected.ts"],
					},
				);
				expect(
					brokenPending.result.pendingFiles
						.find((file) => file.path === ".deltafold/changes/b.ts")
						?.imports.some(
							(entry) =>
								entry.target.kind === "relative" &&
								entry.target.resolvedPath === ".deltafold/changes/a.ts",
						),
				).toBe(true);
				expect(
					brokenPending.result.removals.find((r) => r.path === ".deltafold/changes/a.ts"),
				).toMatchObject({ action: "keep" });

				// 2. Two selected drafts import A and one of those selected drafts has a syntax error.
				const brokenSelected = yield* runAnalysis(
					{
						...baseDefinitions,
						...widgetsPackageFiles,
						".deltafold/changes/a.ts": [
							'import { ProjectChange } from "../definitions.ts";',
							'export const a = ProjectChange.make("change-a", { bump: "minor", area: "api" })`A.`;',
							"",
						].join("\n"),
						".deltafold/drafts/ok.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { group } from "../deltafold.config.ts";',
							'import { a } from "../changes/a.ts";',
							'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
							"",
							"export const ok = ReleaseDraft.make(group, {",
							"\tpackages: [{ package: widgets, changes: [a] }],",
							"});",
							"",
						].join("\n"),
						".deltafold/drafts/broken-selected.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { a } from "../changes/a.ts";',
							"export const broken = ReleaseDraft.make(group, {",
						].join("\n"),
					},
					{
						packages: [configuredPackages[0]],
						consumingDrafts: [
							".deltafold/drafts/ok.ts",
							".deltafold/drafts/broken-selected.ts",
						],
					},
				);
				expect(
					brokenSelected.result.removals.find(
						(r) => r.path === ".deltafold/changes/a.ts",
					),
				).toMatchObject({
					action: "keep",
					reasons: expect.arrayContaining(["uncertain-draft"]),
				});
			}),
		compilerTimeout,
	);

	it.effect(
		"rejects duplicate local const declarations before export and conflicting imported local bindings in drafts",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					...widgetsPackageFiles,
					".deltafold/changes/dup-local.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'const fix = ProjectChange.make("fix-a", { bump: "patch", area: "api" })`A.`;',
						'const fix = ProjectChange.make("fix-b", { bump: "patch", area: "api" })`B.`;',
						"export { fix };",
						"",
					].join("\n"),
					".deltafold/changes/first.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const fix = ProjectChange.make("first-id", { bump: "patch", area: "api" })`First.`;',
						"",
					].join("\n"),
					".deltafold/changes/second.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const next = ProjectChange.make("second-id", { bump: "patch", area: "api" })`Second.`;',
						"",
					].join("\n"),
					".deltafold/drafts/dup-bindings.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { fix as dupLocal } from "../changes/dup-local.ts";',
						'import { fix } from "../changes/first.ts";',
						'import { next as fix } from "../changes/second.ts";',
						'import { widgets } from "../../packages/widgets/.deltafold/package.ts";',
						"",
						"export const draft = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: widgets, changes: [dupLocal, fix] }],",
						"});",
						"",
					].join("\n"),
				};

				const { result } = yield* runAnalysis(files, { packages: [configuredPackages[0]] });

				expect(
					result.diagnostics.some(
						(d) =>
							d.location?.path === ".deltafold/changes/dup-local.ts" &&
							d.message.includes('Local binding "fix" is declared more than once'),
					),
				).toBe(true);
				expect(
					result.diagnostics.some(
						(d) =>
							d.location?.path === ".deltafold/drafts/dup-bindings.ts" &&
							d.message.includes('Local binding "fix" is declared more than once'),
					),
				).toBe(true);
				expect(result.removals.every((proposal) => proposal.action === "keep")).toBe(true);
			}),
		compilerTimeout,
	);

	it.effect(
		"rejects contradicting literal package names and duplicate module/export owners",
		() =>
			Effect.gen(function* () {
				const files = {
					...baseDefinitions,
					"packages/shared.ts": [
						'import { History, Package } from "deltafold";',
						'export const other = Package.make("@acme/other", { history: History.make({ versions: [], migrations: [] }) });',
						"export const dynamic = Package.make(manifestName, { history: History.make({ versions: [], migrations: [] }) });",
						"",
					].join("\n"),
					".deltafold/changes/fix.ts": [
						'import { ProjectChange } from "../definitions.ts";',
						'export const fix = ProjectChange.make("fix-id", { bump: "patch", area: "api" })`Fix.`;',
						"",
					].join("\n"),
					".deltafold/drafts/mismatch.ts": [
						'import { ReleaseDraft } from "@deltafold/release";',
						'import { group } from "../deltafold.config.ts";',
						'import { fix } from "../changes/fix.ts";',
						'import { other } from "../../packages/shared.ts";',
						"",
						"export const draft = ReleaseDraft.make(group, {",
						"\tpackages: [{ package: other, changes: [fix] }],",
						"});",
						"",
					].join("\n"),
				};

				// 1. Literal Package.make("@acme/other") contradicts configured name "@acme/widgets".
				const mismatch = yield* runAnalysis(files, {
					packages: [
						{
							name: "@acme/widgets",
							versionsDir: "packages/widgets/.deltafold/versions",
							module: "packages/shared.ts",
							exportName: "other",
						},
					],
				});
				expect(mismatch.result.packages[0]?.registration).toBeUndefined();
				expect(
					mismatch.result.draftFiles[0]?.drafts[0]?.packages[0]?.packageName,
				).toBeUndefined();
				expect(
					mismatch.result.diagnostics.some(
						(d) =>
							d.reason === "UnknownPackageBinding" &&
							d.message.includes(
								'declares "@acme/other", not configured "@acme/widgets"',
							),
					),
				).toBe(true);
				expect(mismatch.result.removals[0]).toMatchObject({ action: "keep" });

				// 2. Two configured packages claiming the same (module, exportName) are rejected as ambiguous.
				const twoOwners = yield* runAnalysis(
					{
						...files,
						".deltafold/drafts/mismatch.ts": [
							'import { ReleaseDraft } from "@deltafold/release";',
							'import { group } from "../deltafold.config.ts";',
							'import { fix } from "../changes/fix.ts";',
							'import { dynamic } from "../../packages/shared.ts";',
							"",
							"export const draft = ReleaseDraft.make(group, {",
							"\tpackages: [{ package: dynamic, changes: [fix] }],",
							"});",
							"",
						].join("\n"),
					},
					{
						packages: [
							{
								name: "@acme/a",
								versionsDir: "packages/a/.deltafold/versions",
								module: "packages/shared.ts",
								exportName: "dynamic",
							},
							{
								name: "@acme/b",
								versionsDir: "packages/b/.deltafold/versions",
								module: "packages/shared.ts",
								exportName: "dynamic",
							},
						],
					},
				);
				expect(
					twoOwners.result.diagnostics.some(
						(d) =>
							d.reason === "UnknownPackageBinding" &&
							d.message.includes("configured for multiple packages"),
					),
				).toBe(true);
				expect(twoOwners.result.removals[0]).toMatchObject({ action: "keep" });
			}),
		compilerTimeout,
	);

	it.effect(
		"enforces directory boundaries for versionsDir and resolves .js index specifiers to .ts modules",
		() =>
			Effect.gen(function* () {
				const files = {
					"pkg/versions-helper.ts": "export const helper = 1;\n",
					"pkg/versions-archive/1.ts": [
						'import { Version } from "deltafold";',
						'export const version = Version.make("0.9.0", { changes: [] });',
						"",
					].join("\n"),
					"pkg/package.ts": [
						'import { History, Package } from "deltafold";',
						'import { helper } from "./versions-helper.ts";',
						'import { versions } from "./versions/index.ts";',
						"",
						"void helper;",
						'export const pkg = Package.make("@acme/pkg", {',
						"\thistory: History.make({ versions: [...versions], migrations: [] }),",
						"});",
						"",
					].join("\n"),
					"pkg/versions/1.0.0.ts": [
						'import { Version } from "deltafold";',
						'export const version = Version.make("1.0.0", { changes: [] });',
						"",
					].join("\n"),
					"pkg/versions/index.ts": [
						GenConfig.header,
						'import { version as v1 } from "./1.0.0.js";',
						"",
						"export const versions = [v1] as const;",
						"",
					].join("\n"),
				};

				// 1. `./versions-helper.ts` is NOT inside `pkg/versions`, and `./1.0.0.js` resolves to `pkg/versions/1.0.0.ts`.
				const ok = yield* runAnalysis(files, {
					packages: [
						{
							name: "@acme/pkg",
							versionsDir: "pkg/versions",
							module: "pkg/package.ts",
						},
					],
				});
				expect(ok.result.diagnostics).toEqual([]);
				expect(ok.result.packages[0]?.index?.valid).toBe(true);
				expect(ok.result.packages[0]?.index?.versions[0]?.modulePath).toBe(
					"pkg/versions/1.0.0.ts",
				);
				expect(ok.result.packages[0]?.versions.map((v) => v.path)).toEqual([
					"pkg/versions/1.0.0.ts",
				]);

				// 2. Sibling directory `../versions-archive/1.ts` is rejected by managed index boundary check.
				const escapedSibling = yield* runAnalysis(
					{
						...files,
						"pkg/versions/index.ts": [
							GenConfig.header,
							'import { version as v0 } from "../versions-archive/1.ts";',
							"",
							"export const versions = [v0] as const;",
							"",
						].join("\n"),
					},
					{
						packages: [
							{
								name: "@acme/pkg",
								versionsDir: "pkg/versions",
								module: "pkg/package.ts",
							},
						],
					},
				);
				expect(escapedSibling.result.packages[0]?.index?.valid).toBe(false);
				expect(escapedSibling.result.packages[0]?.versions).toEqual([]);
				expect(
					escapedSibling.result.diagnostics.some(
						(d) =>
							d.reason === "InvalidVersionIndex" &&
							d.location?.path === "pkg/versions/index.ts",
					),
				).toBe(true);
			}),
		compilerTimeout,
	);
});
