import { Array as Arr, Effect, Order } from "effect";
import type { Identifier, Node, SourceFile, StringLiteralLikeNode } from "typescript/ast";
import {
	isCallExpression,
	isIdentifier,
	isPropertyAccessExpression,
	isStringLiteralLikeNode,
	isVariableDeclaration,
	SyntaxKind,
} from "typescript/ast";
import type { Project } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import { ReleaseSource } from "../workspace/index.ts";
import type { Reader } from "./reader.ts";
import { ask } from "./reader.ts";
import { unwrap } from "./syntax.ts";

const concurrency = 8;

type Load = {
	readonly specifier: StringLiteralLikeNode;
	/** The local `require` to check for shadowing, unless `createRequire` made the function. */
	readonly callee: Node | undefined;
};

const isCreateRequire = (node: Node) =>
	(isIdentifier(node) && node.text === "createRequire") ||
	(isPropertyAccessExpression(node) && node.name.text === "createRequire");

/** Finds `require("…")` and `require.resolve("…")`, also for a function from `createRequire`. */
const loadsOf = (file: SourceFile): ReadonlyArray<Load> => {
	if (!/require/i.test(file.text)) return [];

	const created = new Set<string>();
	const calls: Array<{ readonly callee: Identifier; readonly specifier: StringLiteralLikeNode }> =
		[];

	const visit = (node: Node): void => {
		if (
			isVariableDeclaration(node) &&
			isIdentifier(node.name) &&
			node.initializer !== undefined
		) {
			const value = unwrap(node.initializer);

			if (isCallExpression(value) && isCreateRequire(value.expression))
				created.add(node.name.text);
		}

		if (isCallExpression(node)) {
			const target = node.expression;
			const callee =
				isPropertyAccessExpression(target) && target.name.text === "resolve"
					? target.expression
					: target;
			const [argument] = node.arguments;

			if (isIdentifier(callee) && argument !== undefined && isStringLiteralLikeNode(argument))
				calls.push({ callee, specifier: argument });
		}

		node.forEachChild(visit);
	};

	visit(file);

	return calls.flatMap(({ callee, specifier }): ReadonlyArray<Load> => {
		if (created.has(callee.text)) return [{ specifier, callee: undefined }];

		return callee.text === "require" ? [{ specifier, callee }] : [];
	});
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

/**
 * Finds the modules of the loaded projects that import or require each pending file. The
 * compiler does not resolve every specifier: it skips `require` in TypeScript files, and a
 * file that no config includes has no `paths`. An unresolved alias could name any pending
 * file, so it counts as an import of each one.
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

		/** The pending files that a specifier could name when the compiler did not resolve it. */
		const candidates = (project: Project, from: string, specifier: string) => {
			if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
				const target = keyOf(
					workspace,
					ReleaseSource.join(ReleaseSource.dirname(from), specifier),
				);

				return keys.flatMap(({ key, path }) => (key === target ? path : []));
			}

			if (isAlias(project, specifier)) return pending;

			// A package can import its own files by name, through its `exports`.
			const [, segment] = /\/([^/]+)$/.exec(withoutExtension(specifier)) ?? [];

			return segment === undefined
				? []
				: keys.flatMap(({ key, path }) =>
						key.endsWith(`/${workspace.canonical(segment)}`) ? path : [],
					);
		};

		const scan = (project: Project, fileName: string) =>
			Effect.gen(function* () {
				const file = yield* ask(() => project.program.getSourceFile(fileName));
				const from = reader.pathOf(fileName);

				if (file === undefined || from === undefined) return;

				const { checker, program } = project;
				const isLocal = (callee: Node) =>
					Effect.map(
						ask(() => checker.getSymbolAtLocation(callee)),
						(symbol) =>
							symbol?.declarations.some(
								({ kind, path }) =>
									path === file.path && kind !== SyntaxKind.SourceFile,
							) === true,
					);
				const specifiers = file.imports.filter(isStringLiteralLikeNode);

				for (const { callee, specifier } of loadsOf(file)) {
					if (callee === undefined || !(yield* isLocal(callee)))
						specifiers.push(specifier);
				}

				if (specifiers.length === 0) return;

				const symbols = yield* ask(() => checker.getSymbolAtLocation(specifiers));
				const targets = new Set<string>();

				for (const [index, specifier] of specifiers.entries()) {
					const symbol = symbols[index];
					const resolved =
						symbol?.declarations.map((handle) => handle.path) ??
						(yield* ask(() =>
							program.getResolvedModuleFromModuleSpecifier(specifier, fileName),
						).pipe(Effect.map((module) => module && [module.resolvedFileName])));
					const paths =
						resolved?.flatMap((path) => reader.pathOf(path) ?? []) ??
						candidates(project, from, specifier.text);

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
