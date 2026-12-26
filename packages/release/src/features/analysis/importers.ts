import { Array as Arr, Effect, Order } from "effect";
import type { Node, SourceFile } from "typescript/ast";
import {
	isCallExpression,
	isIdentifier,
	isNoSubstitutionTemplateLiteral,
	isPropertyAccessExpression,
	isStringLiteral,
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

type Load = { readonly specifier: string; readonly callee: Node; readonly created: boolean };

const isCreateRequire = (node: Node) =>
	(isIdentifier(node) && node.text === "createRequire") ||
	(isPropertyAccessExpression(node) && node.name.text === "createRequire");

/** Finds `require("…")` and `require.resolve("…")`, also for a function from `createRequire`. */
const loadsOf = (file: SourceFile): ReadonlyArray<Load> => {
	if (!/require/i.test(file.text)) return [];

	const created = new Set<string>();
	const calls: Array<{
		readonly name: string;
		readonly specifier: string;
		readonly callee: Node;
	}> = [];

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

			if (
				isIdentifier(callee) &&
				argument !== undefined &&
				(isStringLiteral(argument) || isNoSubstitutionTemplateLiteral(argument))
			)
				calls.push({ name: callee.text, specifier: argument.text, callee });
		}

		node.forEachChild(visit);
	};

	visit(file);

	return calls.flatMap(({ callee, name, specifier }) =>
		name === "require" || created.has(name)
			? [{ specifier, callee, created: created.has(name) }]
			: [],
	);
};

const withoutExtension = (path: string) =>
	path.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

const keyOf = (workspace: TypeScript.Workspace, path: string) =>
	withoutExtension(workspace.canonical(workspace.absolute(path)));

/**
 * Finds the modules of the loaded projects that import or require each pending file. The
 * compiler does not resolve `require` in TypeScript files, so this compares paths without
 * extensions. An alias matches every pending file with the same last segment.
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

		const requiredBy = (from: string, specifier: string) => {
			if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
				const target = keyOf(
					workspace,
					ReleaseSource.join(ReleaseSource.dirname(from), specifier),
				);

				return keys.flatMap(({ key, path }) => (key === target ? path : []));
			}

			// A bare package name cannot name a file of the pending directory.
			if (!/[#/]/.test(specifier)) return [];

			const segment = workspace.canonical(withoutExtension(specifier).replace(/^.*[#/]/, ""));

			return keys.flatMap(({ key, path }) => (key.endsWith(`/${segment}`) ? path : []));
		};

		const scan = (project: Project, fileName: string) =>
			Effect.gen(function* () {
				const file = yield* ask(() => project.program.getSourceFile(fileName));
				const from = reader.pathOf(fileName);

				if (file === undefined || from === undefined) return;

				const { checker } = project;
				const targets = new Set<string>();
				const specifiers: ReadonlyArray<Node> = file.imports;

				if (specifiers.length > 0) {
					for (const symbol of yield* ask(() =>
						checker.getSymbolAtLocation(specifiers),
					)) {
						for (const handle of symbol?.declarations ?? []) {
							const path = reader.pathOf(handle.path);

							if (path !== undefined) targets.add(path);
						}
					}
				}

				for (const { callee, created, specifier } of loadsOf(file)) {
					const paths = requiredBy(from, specifier);

					if (paths.length === 0) continue;

					const symbol = created
						? undefined
						: yield* ask(() => checker.getSymbolAtLocation(callee));
					const shadowed = symbol?.declarations.some(
						({ kind, path }) => path === file.path && kind !== SyntaxKind.SourceFile,
					);

					if (shadowed !== true) for (const path of paths) targets.add(path);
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
