import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node, SourceFile, StringLiteralLikeNode } from "typescript/ast";
import {
	isCallExpression,
	isIdentifier,
	isPropertyAccessExpression,
	isStringLiteralLikeNode,
	SyntaxKind,
} from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { ModuleMap } from "./module-map.ts";
import { readModuleMap, targetsOf } from "./module-map.ts";
import type { Reader } from "./reader.ts";
import { ask } from "./reader.ts";

const concurrency = 8;

type Call = {
	/** The called function, or the function whose `resolve` is called. */
	readonly callee: Node;
	readonly specifier: StringLiteralLikeNode;
};

type Loads = {
	/** Calls of a name `require`, which can be a local function. */
	readonly required: ReadonlyArray<Call & { readonly callee: Identifier }>;
	/** Calls of other functions, which can come from `createRequire`. */
	readonly others: ReadonlyArray<Call>;
	/** Names `require` in any other use, such as `const load = require`. */
	readonly passed: ReadonlyArray<Identifier>;
	readonly strings: ReadonlyArray<StringLiteralLikeNode>;
	readonly creates: boolean;
};

const loaderPattern = /\brequire\b|createRequire/;

/** Finds the calls that can load a module and the places where a loader can come from. */
const loadsOf = (file: SourceFile): Loads => {
	const required: Array<Loads["required"][number]> = [];
	const others: Array<Call> = [];
	const passed: Array<Identifier> = [];
	const strings: Array<StringLiteralLikeNode> = [];
	const direct = new Set<Node>();
	let creates = false;

	const visit = (node: Node): void => {
		if (isStringLiteralLikeNode(node)) strings.push(node);

		if ((isIdentifier(node) || isStringLiteralLikeNode(node)) && node.text === "createRequire")
			creates = true;

		if (isIdentifier(node) && node.text === "require") {
			const { parent } = node;
			// `require.main` and `require.cache` load nothing.
			const inspected =
				isPropertyAccessExpression(parent) &&
				parent.expression === node &&
				parent.name.text !== "resolve";

			if (!direct.has(node) && !inspected) passed.push(node);
		}

		if (isCallExpression(node)) {
			const target = node.expression;
			const callee =
				isPropertyAccessExpression(target) && target.name.text === "resolve"
					? target.expression
					: target;
			const [specifier] = node.arguments;

			if (specifier !== undefined && isStringLiteralLikeNode(specifier)) {
				if (isIdentifier(callee) && callee.text === "require") {
					direct.add(callee);
					required.push({ callee, specifier });
				} else others.push({ callee, specifier });
			}
		}

		node.forEachChild(visit);
	};

	visit(file);

	return { required, others, passed, strings, creates };
};

const withoutExtension = (path: string) =>
	path.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

const keyOf = (workspace: TypeScript.Workspace, path: string) =>
	withoutExtension(workspace.canonical(workspace.absolute(path)));

/** Whether an unresolved specifier could be an alias from `paths` or a package's `imports`. */
const isAlias = ({ configFileName, program }: Project, specifier: string) => {
	if (specifier.startsWith("node:")) return false;

	// Without a config the aliases are unknown, so any name could be one.
	if (configFileName === undefined || /^(?:#|@\/|~)/.test(specifier)) return true;

	return Object.keys(program.getCompilerOptions().paths ?? {}).some((pattern) => {
		const [start = "", end] = pattern.split("*");

		return end === undefined
			? specifier === pattern
			: specifier.startsWith(start) && specifier.endsWith(end);
	});
};

/** A package that contains a pending file, so its manifest can point to the file. */
type Enclosing = { readonly directory: string; readonly manifest: ModuleMap };

const enclosingPackages = (workspace: TypeScript.Workspace, pending: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const found = new Map<string, Enclosing | undefined>();

		for (const path of pending) {
			let directory = ReleaseSource.dirname(path);

			while (!found.has(directory)) {
				const text = yield* workspace
					.read(ReleaseSource.join(directory, "package.json"))
					.pipe(Effect.orElseSucceed(() => ""));
				const manifest = readModuleMap(text.replace(/^\uFEFF/, ""));
				found.set(directory, manifest && { directory, manifest });
				directory = ReleaseSource.dirname(directory);
			}
		}

		return [...found.values()].filter((entry) => entry !== undefined);
	});

/** Whether a function comes from another module that creates or wraps a loader. */
const isImportedLoader = (reader: Reader, project: Project, file: SourceFile, callee: Node) =>
	Effect.gen(function* () {
		const name = isPropertyAccessExpression(callee) ? callee.name : callee;
		const symbol = yield* ask(() => project.checker.getSymbolAtLocation(name));

		if (symbol === undefined) return false;

		const source = { path: reader.pathOf(file.fileName), file, project };
		const [handle] = (yield* reader.chainOf(source, symbol)).at(-1)?.declarations ?? [];

		if (handle === undefined || handle.path === file.path) return false;

		const origin = yield* ask(() => project.program.getSourceFileByPath(handle.path));

		return (
			origin !== undefined &&
			reader.pathOf(origin.fileName) !== undefined &&
			loaderPattern.test(origin.text)
		);
	});

/**
 * Finds the modules of the loaded projects that import or require each pending file. The
 * compiler does not resolve every specifier: it skips `require` in TypeScript files, and a
 * file that no config includes has no `paths`. A specifier that could name a pending file
 * counts as an import of it.
 */
export const findImporters = (
	workspace: TypeScript.Workspace,
	reader: Reader,
	projects: ReadonlyArray<Project>,
	pending: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const importers = new Map(pending.map((path) => [path, new Set<string>()]));
		const keys = pending.map((path) => ({ path, key: keyOf(workspace, path) }));

		const packages = yield* enclosingPackages(workspace, pending);
		const pathsOf = (matches: (key: string) => boolean) =>
			keys.flatMap(({ key, path }) => (matches(key) ? path : []));

		/** Follows the manifest of each package around the files, under all conditions. */
		const mapped = (specifier: string) => {
			const targets = new Set(
				packages.flatMap(({ directory, manifest }) =>
					targetsOf(manifest, specifier).map((target) =>
						keyOf(workspace, ReleaseSource.join(directory, target)),
					),
				),
			);

			return pathsOf((key) => targets.has(key));
		};

		/** Matches by the last segment, for a path from an unknown directory. */
		const similar = (specifier: string) => {
			const path = withoutExtension(specifier.replaceAll("\\", "/").replace(/\/$/, ""));
			const [, segment] = /\/([^/]+)$/.exec(path) ?? [];

			if (/(?:^|\/)\.{1,2}$/.test(path))
				return pending.filter((file) => /\/index\.[^/]+$/.test(file));

			return segment === undefined
				? []
				: pathsOf((key) => key.endsWith(`/${workspace.canonical(segment)}`));
		};

		/** The pending files that a specifier could name when the compiler did not resolve it. */
		const candidates = (project: Project, from: string, specifier: string) => {
			if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
				const target = keyOf(
					workspace,
					ReleaseSource.join(ReleaseSource.dirname(from), specifier),
				);

				return pathsOf((key) => key === target);
			}

			return isAlias(project, specifier)
				? pending
				: [...similar(specifier), ...mapped(specifier)];
		};

		const scan = (project: Project, fileName: string) =>
			Effect.gen(function* () {
				const file = yield* ask(() => project.program.getSourceFile(fileName));
				const from = reader.pathOf(fileName);

				if (file === undefined || from === undefined) return;

				const { checker, program } = project;
				const isLocal = (name: Identifier) =>
					Effect.map(
						ask(() => checker.getSymbolAtLocation(name)),
						(symbol) =>
							symbol?.declarations.some(
								({ kind, path }) =>
									path === file.path && kind !== SyntaxKind.SourceFile,
							) === true,
					);
				const { creates, others, passed, required, strings } = loadsOf(file);
				const specifiers = file.imports.filter(isStringLiteralLikeNode);
				const targets = new Set<string>();
				let hasLoader = creates;

				for (const name of passed) hasLoader ||= !(yield* isLocal(name));

				/** What a call could load when the directory it loads from is unknown. */
				const loadable = ({ specifier: { text } }: Call) => [
					...candidates(project, from, text),
					...similar(text),
				];

				if (hasLoader) {
					// Any call or path in the file can belong to the loader.
					const imported = new Set<Node>(specifiers);

					for (const call of [...required, ...others])
						for (const path of loadable(call)) targets.add(path);

					for (const string of strings)
						if (!imported.has(string))
							for (const path of similar(string.text)) targets.add(path);
				} else {
					for (const { callee, specifier } of required)
						if (!(yield* isLocal(callee))) specifiers.push(specifier);

					for (const call of others) {
						const paths = loadable(call);

						if (
							paths.length > 0 &&
							(yield* isImportedLoader(reader, project, file, call.callee))
						)
							for (const path of paths) targets.add(path);
					}
				}

				const symbols =
					specifiers.length === 0
						? []
						: yield* ask(() => checker.getSymbolAtLocation(specifiers));

				for (const [index, specifier] of specifiers.entries()) {
					const symbol = symbols[index];
					const resolved =
						symbol?.declarations.map((handle) => handle.path) ??
						(yield* ask(() =>
							program.getResolvedModuleFromModuleSpecifier(specifier, fileName),
						).pipe(Effect.map((module) => module && [module.resolvedFileName])));
					// The compiler can resolve to declarations while the program loads another file.
					const paths =
						resolved === undefined
							? candidates(project, from, specifier.text)
							: [
									...resolved.flatMap((path) => reader.pathOf(path) ?? []),
									...mapped(specifier.text),
								];

					for (const path of paths) targets.add(path);
				}

				const found = [...targets].flatMap((path) => importers.get(path) ?? []);

				if (found.length === 0) return;

				const { path } = yield* reader.accept(project, file);

				if (path !== undefined) for (const importer of found) importer.add(path);
			});

		for (const project of pending.length === 0 ? [] : projects) {
			const names = yield* ask(() => project.program.getSourceFileNames());

			yield* Effect.forEach(
				names.filter((name) => reader.pathOf(name) !== undefined),
				(name) => scan(project, name),
				{ concurrency, discard: true },
			);
		}

		return new Map(
			Array.from(importers, ([path, found]) => [path, Arr.sort(found, Order.String)]),
		);
	});
