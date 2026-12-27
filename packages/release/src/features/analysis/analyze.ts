import { Effect } from "effect";
import type { Project } from "typescript/async";

import { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { RegisteredPackage } from "./areas.ts";
import { makeAreas } from "./areas.ts";
import { readPending } from "./changes.ts";
import type { Context } from "./context.ts";
import { reportTo } from "./context.ts";
import type { Analysis, Change, DraftContent, SourceIssue, VersionIndex } from "./contract.ts";
import { readDraft } from "./drafts.ts";
import type { Evidence } from "./evidence.ts";
import { changedFiles, SourceChanged } from "./evidence.ts";
import { makeGraph } from "./graph.ts";
import type { Reader, Source } from "./reader.ts";
import { AnalysisFailed, ask, makeReader, openSources } from "./reader.ts";
import { openRuntimeFiles } from "./runtime-files.ts";
import { isDeclarationFile, spanOf } from "./syntax.ts";
import { readIndex } from "./versions.ts";

export type AnalyzeOptions = {
	/**
	 * Every package that can hold pending changes or drafts, including the packages of other
	 * release groups. Drafts of a package that is missing here are not found.
	 */
	readonly packages: ReadonlyArray<RegisteredPackage>;
};

const modules = "**/*.{ts,mts,cts}";
// A draft in another file type still uses pending files, so find it and report it.
const draftModules = "**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}";
const concurrency = 8;

/** Finds duplicate ids among the changes that a release copies. */
const duplicateChanges = (changes: ReadonlyArray<Change>): ReadonlyArray<SourceIssue> => {
	const first = new Map<string, Change>();

	return changes.flatMap((change): ReadonlyArray<SourceIssue> => {
		if (change.source.kind === "history" || change.source.kind === "module") return [];

		const other = first.get(change.id);

		if (other === undefined) {
			first.set(change.id, change);

			return [];
		}

		return [
			{
				reason: "DuplicateChange",
				message: `Change "${change.id}" is declared more than once.`,
				subjects: [change.id],
				location: change.location,
				related: [{ location: other.location, message: "Also declared here." }],
			},
		];
	});
};

/** Finds changes that drafts assign to the same package more than once. */
const duplicateAssignments = (
	drafts: ReadonlyArray<DraftContent>,
	changes: ReadonlyMap<string, Change>,
): ReadonlyArray<SourceIssue> => {
	const first = new Map<string, DraftContent["assignments"][number]>();

	return drafts.flatMap(({ assignments }) =>
		assignments.flatMap((assignment): ReadonlyArray<SourceIssue> => {
			const id = changes.get(assignment.change)?.id ?? assignment.change;
			const key = JSON.stringify([assignment.package, id]);
			const other = first.get(key);

			if (other === undefined) {
				first.set(key, assignment);

				return [];
			}

			return [
				{
					reason: "DuplicateAssignment",
					message: `Change "${id}" is assigned to "${assignment.package}" more than once.`,
					subjects: [id, assignment.package],
					location: assignment.location,
					related: [{ location: other.location, message: "Also assigned here." }],
				},
			];
		}),
	);
};

const readSyntaxErrors = ({ file, project }: Source, path: string) =>
	Effect.map(
		ask(() => project.program.getSyntacticDiagnostics(file.fileName)),
		(diagnostics) =>
			diagnostics.map(({ end, pos, text }): SourceIssue => ({
				reason: "SyntaxError",
				message: text,
				subjects: [],
				location: { path, span: spanOf(file, pos, end) },
			})),
	);

/** Records each project's configuration, because it decides how modules resolve. */
const recordConfigs = (reader: Reader, projects: ReadonlyArray<Project>) =>
	Effect.forEach(
		projects,
		(project) =>
			Effect.gen(function* () {
				const { program } = project;

				for (const name of yield* ask(() => program.getConfigFileNames())) {
					const file = yield* ask(() => program.getConfigSourceFile(name));

					if (file !== undefined) yield* reader.accept(project, file);
				}
			}),
		{ discard: true },
	);

const nothing: Omit<Analysis, "evidence"> = {
	changes: [],
	pending: [],
	drafts: [],
	indexes: [],
	issues: [],
	uncertain: [],
};

/**
 * Reads the pending changes, drafts, and version indexes of a workspace without running any
 * of them. It writes nothing, and starts the compiler only when there is a file to read. It
 * fails with `SourceChanged` when a file changes while it runs.
 */
export const analyze = Effect.fn("deltafold.release.analyze")(function* (options: AnalyzeOptions) {
	const workspace = yield* TypeScript.Workspace;
	const packages = options.packages.map((entry) => ({ ...entry }));
	const areas = makeAreas(workspace, packages);
	const directories = Object.values(areas.directories).flat();

	for (const path of directories) {
		if (/[*?[\]{}()!]/.test(path))
			return yield* new TypeScript.ReadFailed({
				root: workspace.root,
				path,
				reason: "pattern",
			});
	}

	const discover = (names: ReadonlyArray<string>, files: string) =>
		Effect.gen(function* () {
			const patterns = names.map((name) => ReleaseSource.join(name, files));

			// A directory that cannot be listed can hold the only draft.
			return { patterns, paths: yield* workspace.match(patterns, { complete: true }) };
		});
	const pendingMatch = yield* discover(areas.directories.pending, modules);
	const draftMatch = yield* discover(areas.directories.draft, draftModules);
	const historyMatch = yield* discover(areas.directories.history, modules);
	const matches: Evidence["matches"] = [pendingMatch, draftMatch, historyMatch];
	const paths = [...new Set(matches.flatMap((match) => match.paths))].filter(
		(path) => !isDeclarationFile(path),
	);
	const texts = yield* Effect.forEach(
		paths,
		(path) => Effect.map(workspace.read(path), (text) => [path, text] as const),
		{ concurrency },
	);
	const files = new Map(texts);

	if (paths.length === 0)
		return {
			...nothing,
			evidence: {
				files,
				matches,
				mappings: new Map(),
				references: new Map(),
				unread: undefined,
				targets: new Map(),
				removable: [],
				packages,
				result: nothing,
			},
		} satisfies Analysis;

	const { compilerPath, snapshot } = yield* openSources(workspace, texts);
	const projects = snapshot.getProjects();
	const removable = [...pendingMatch.paths, ...draftMatch.paths].filter(
		(path) => !isDeclarationFile(path),
	);
	const runtime = yield* openRuntimeFiles(workspace, projects, removable);
	const reader = makeReader(workspace, files, runtime);
	const inputs = { files, matches, mappings: reader.mappings };
	const issues: Array<SourceIssue> = [];
	const uncertain = new Set<string>();
	const changes = new Map<string, Change>();
	const sources = new Map<string, Source>();
	const malformed = new Set<string>();

	for (const path of paths) {
		const name = compilerPath(path);
		const project = yield* ask(() => snapshot.getDefaultProjectForFile(name));
		const source = project === undefined ? undefined : yield* reader.load(project, name);

		if (project === undefined || source === undefined)
			return yield* new AnalysisFailed({ cause: `The compiler did not load ${path}` });

		sources.set(path, source);
		const errors = yield* readSyntaxErrors(source, path);

		if (errors.length === 0) continue;

		issues.push(...errors);
		malformed.add(path);

		if (areas.areaOf(path) !== "pending") uncertain.add(path);
	}

	yield* recordConfigs(reader, projects);
	const graph = yield* makeGraph(workspace, reader, runtime, projects, removable);
	const context: Context = { reader, areas, graph, changes, report: reportTo(issues) };

	/** The sources of one area that the compiler could parse. */
	const parsed = (match: Evidence["matches"][number]) =>
		match.paths.flatMap((path) => {
			const source = sources.get(path);

			return source === undefined || malformed.has(path) ? [] : [{ path, source }];
		});
	const pending = [];

	for (const { path, source } of parsed(pendingMatch))
		pending.push(yield* readPending(context, source, path));

	for (const path of pendingMatch.paths) {
		if (malformed.has(path)) pending.push({ path, changes: [], complete: false });
	}

	const registered = new Set(packages.map(({ name }) => name));
	const drafts: Array<DraftContent> = [];

	for (const { path, source } of parsed(draftMatch)) {
		const draft = yield* readDraft(context, source, path, registered);

		if (draft === undefined) uncertain.add(path);
		else drafts.push(draft);
	}

	const indexes: Array<VersionIndex> = [];

	for (const registeredPackage of packages) {
		const path = ReleaseSource.join(areas.versionsOf(registeredPackage), "index.ts");
		const source = sources.get(path);

		if (source === undefined || malformed.has(path)) continue;

		const index = yield* readIndex(context, source, path, registeredPackage.name);

		if (index === undefined) uncertain.add(path);
		else indexes.push(index);
	}

	const references = yield* graph.references;
	const targets = yield* graph.targetsOf([...files.keys()]);
	const unread = graph.unread();
	const leadingTo = (path: string) => references.get(path) ?? { importers: [], mentions: [] };

	if (unread !== undefined) {
		const { limit, path } = unread;
		uncertain.add(path);
		issues.push({
			reason: "UnreadWorkspace",
			message:
				limit === undefined
					? `Cannot search the workspace for references, because ${path} is a link, cannot be read, or has too many links to it.`
					: `The search for references in hidden directories stopped at ${path}, because it reached its limit of ${limit} steps. Every pending file is kept.`,
			subjects: [path],
			location: { path },
		});
	}

	const changed = yield* changedFiles(workspace, inputs);

	if (changed.length > 0) return yield* new SourceChanged({ paths: changed });

	// A draft that depends on a condition can assign other changes than it shows.
	const found = Array.from(changes.values(), (change) =>
		reader.isProven() ? change : { ...change, identity: "unverified" as const },
	);

	const result: typeof nothing = {
		changes: found,
		pending: pending.map((file) => ({
			...file,
			...leadingTo(file.path),
		})),
		drafts: drafts.map((draft) => ({ ...draft, ...leadingTo(draft.path) })),
		indexes,
		issues: [...issues, ...duplicateChanges(found), ...duplicateAssignments(drafts, changes)],
		uncertain: [...uncertain],
	};

	return {
		...result,
		evidence: {
			...inputs,
			references,
			unread: unread?.path,
			targets,
			removable,
			packages,
			result,
		},
	} satisfies Analysis;
}, Effect.scoped);
