import { Effect, Schema } from "effect";
import type {
	Declaration,
	Expression,
	Node,
	SourceFile,
	VariableDeclaration,
} from "typescript/ast";
import {
	isCallExpression,
	isIdentifier,
	isObjectLiteralExpression,
	isPropertyAccessExpression,
	isShorthandPropertyAssignment,
	isExpressionStatement,
	isVariableDeclaration,
	getCombinedNodeFlags,
	NodeFlags,
	SyntaxKind,
} from "typescript/ast";
import type { NodeHandle, Project, Symbol, Type } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import * as PackageConfig from "../../configs/package.ts";
import { readManifest } from "../../foundation/npm/index.ts";
import type { Location } from "./contract.ts";
import { SourceChanged } from "./evidence.ts";
import { literalText, propertyOf, referenceName, spanOf, unwrap } from "./syntax.ts";

/** The compiler stopped answering, so there is no analysis. */
export class AnalysisFailed extends Schema.TaggedError<
	AnalysisFailed,
	{ readonly brand: unique symbol }
>()("@deltafold/release/AnalysisFailed", { cause: Schema.Unknown }) {
	override get message() {
		return "The TypeScript compiler could not analyze the release files";
	}
}

/** A file as one compiler project sees it. Projects do not share symbols. */
export type Source = {
	/** Root-relative, or `undefined` for an installed file or one outside the root. */
	readonly path: string | undefined;
	readonly file: SourceFile;
	readonly project: Project;
};

export type Declared = { readonly source: Source; readonly declaration: VariableDeclaration };

type Failure = AnalysisFailed | SourceChanged;

export const ask = <A>(request: () => Promise<A>) =>
	Effect.tryPromise({ try: request, catch: (cause) => new AnalysisFailed({ cause }) });

export const withoutByteOrderMark = (text: string) =>
	text.startsWith("\uFEFF") ? text.slice(1) : text;

export const locationOf = ({ file, path }: Source, node: Node): Location => ({
	path: path ?? file.fileName,
	span: spanOf(file, node.getStart(file), node.end),
});

const literalTypeValue = (type: Type) =>
	"value" in type && typeof type.value === "string" ? type.value : undefined;

const corePackage = "deltafold";

const aliasKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.ExportSpecifier,
	SyntaxKind.ImportClause,
	SyntaxKind.ImportSpecifier,
	SyntaxKind.NamespaceExport,
	SyntaxKind.NamespaceImport,
]);

// A member of the `Definition` type is also called `make`, and any object can have that type.
const definingKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.FunctionDeclaration,
	SyntaxKind.VariableDeclaration,
	SyntaxKind.ExportSpecifier,
	SyntaxKind.ImportSpecifier,
]);

const symbolAt = (source: Source, node: Node) => {
	const { checker } = source.project;
	const { parent } = node;

	return isShorthandPropertyAssignment(parent) && parent.name === node
		? ask(() => checker.getShorthandAssignmentValueSymbol(parent))
		: ask(() => checker.getSymbolAtLocation(node));
};

/** The string literal type that an expression's property has. */
const literalPropertyOf = (source: Source, node: Node, name: string) =>
	Effect.gen(function* () {
		const { checker } = source.project;
		const type = yield* ask(() => checker.getTypeAtLocation(node));
		const property = yield* ask(() => checker.getTypeOfPropertyOfType(type, name));

		return property === undefined ? undefined : literalTypeValue(property);
	});

/**
 * Reads compiler sources and records the text of each workspace file it touches in `files`.
 */
export const makeReader = (workspace: TypeScript.Workspace, files: Map<string, string>) => {
	const prefix = workspace.root.replace(/\/?$/, "/");
	const names = new Map<string, string>();
	const packages = new Map<string, string | undefined>();

	for (const path of files.keys()) names.set(workspace.canonical(workspace.absolute(path)), path);

	/** Compiler paths can be case-folded, so this prefers the name analysis already uses. */
	const pathOf = (absolutePath: string) => {
		const key = workspace.canonical(absolutePath);

		if (!key.startsWith(workspace.canonical(prefix))) return undefined;

		const path = names.get(key) ?? absolutePath.slice(prefix.length);

		return path.split("/").includes("node_modules") ? undefined : path;
	};

	const accept = (project: Project, file: SourceFile): Effect.Effect<Source, Failure> =>
		Effect.gen(function* () {
			const path = pathOf(file.fileName);

			if (path === undefined) return { path, file, project };

			names.set(workspace.canonical(file.fileName), path);
			const known = files.get(path);
			const text =
				known ??
				(yield* workspace
					.read(path)
					.pipe(Effect.mapError(() => new SourceChanged({ paths: [path] }))));
			files.set(path, text);

			if (withoutByteOrderMark(text) !== file.text)
				return yield* new SourceChanged({ paths: [path] });

			return { path, file, project };
		});

	const load = (project: Project, fileName: string) =>
		Effect.gen(function* () {
			const file = yield* ask(() => project.program.getSourceFile(fileName));

			return file === undefined ? undefined : yield* accept(project, file);
		});

	const nextAlias = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const { checker, program } = source.project;
			const [handle] = symbol.declarations;

			if (handle === undefined || !aliasKinds.has(handle.kind)) return undefined;

			// A barrel on the way decides what the name means, so it is evidence too.
			const file = yield* ask(() => program.getSourceFileByPath(handle.path));

			if (file !== undefined) yield* accept(source.project, file);

			return yield* ask(() => checker.getImmediateAliasedSymbol(symbol));
		});

	/** The symbol at the end of a chain of imports and re-exports. */
	const aliased = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			let current = symbol;

			for (;;) {
				const next: Symbol | undefined = yield* nextAlias(source, current);

				if (next === undefined) return current;

				current = next;
			}
		});

	const nodeOf = (source: Source, handle: NodeHandle<Declaration>) =>
		Effect.gen(function* () {
			const node = yield* ask(() => handle.resolve(source.project));

			if (node === undefined) return undefined;

			return { source: yield* accept(source.project, node.getSourceFile()), node };
		});

	/** The `const` that a symbol names, through any imports and re-exports. */
	const constantOf = (
		source: Source,
		symbol: Symbol,
	): Effect.Effect<Declared | undefined, Failure> =>
		Effect.gen(function* () {
			const target = yield* aliased(source, symbol);
			const [handle, ...others] = target.declarations.filter(
				({ kind }) =>
					kind !== SyntaxKind.TypeAliasDeclaration &&
					kind !== SyntaxKind.InterfaceDeclaration,
			);

			if (handle === undefined || others.length > 0) return undefined;

			const found = yield* nodeOf(source, handle);

			if (
				found === undefined ||
				!isVariableDeclaration(found.node) ||
				!isIdentifier(found.node.name) ||
				(getCombinedNodeFlags(found.node) & NodeFlags.Const) === 0
			)
				return undefined;

			return { source: found.source, declaration: found.node };
		});

	const declarationOf = (source: Source, expression: Expression) =>
		Effect.gen(function* () {
			const name = referenceName(unwrap(expression));
			const symbol = name === undefined ? undefined : yield* symbolAt(source, name);

			return symbol === undefined ? undefined : yield* constantOf(source, symbol);
		});

	/** Follows constants to the expression that gives the value. It evaluates nothing. */
	const valueOf = (source: Source, expression: Expression) =>
		Effect.gen(function* () {
			let current = { source, expression: unwrap(expression) };
			const seen = new Set<string>();

			for (;;) {
				const declared = yield* declarationOf(current.source, current.expression);
				const initializer = declared?.declaration.initializer;

				if (declared === undefined || initializer === undefined) return current;

				const key = `${declared.source.file.fileName}:${declared.declaration.pos}`;

				if (seen.has(key)) return current;

				seen.add(key);
				current = { source: declared.source, expression: unwrap(initializer) };
			}
		});

	/** The string an expression must have: a literal, a constant, or a JSON module's field. */
	const stringOf = (source: Source, expression: Expression) =>
		Effect.gen(function* () {
			const value = yield* valueOf(source, expression);
			const text = literalText(value.expression);

			if (text !== undefined || !isPropertyAccessExpression(value.expression)) return text;

			const { expression: object, name } = value.expression;
			const symbol = yield* symbolAt(value.source, object);
			const target = symbol === undefined ? undefined : yield* aliased(value.source, symbol);
			const [handle] = target?.declarations ?? [];
			const json = handle === undefined ? undefined : yield* nodeOf(value.source, handle);

			if (json === undefined || !json.source.file.fileName.endsWith(".json"))
				return undefined;

			const [statement] = json.source.file.statements;

			if (statement === undefined || !isExpressionStatement(statement)) return undefined;

			if (!isObjectLiteralExpression(statement.expression)) return undefined;

			const field = propertyOf(statement.expression, name.text);

			return typeof field === "string" ? undefined : literalText(field);
		});

	/** The name of the nearest package that contains a file. */
	const packageOf = (absolutePath: string): Effect.Effect<string | undefined> =>
		Effect.gen(function* () {
			const directory = absolutePath.slice(0, absolutePath.lastIndexOf("/"));

			if (directory === "" || !directory.includes("/")) return undefined;

			if (packages.has(directory)) return packages.get(directory);

			// Workspace paths are joined to the root, so reach other directories through it.
			const up = workspace.root.split("/").filter((part) => part !== "").length;
			const inside = pathOf(`${directory}/package.json`);
			const path =
				inside ??
				`${"../".repeat(up)}${directory.replace(/^[A-Za-z]:/, "").replace(/^\//, "")}/package.json`;
			const text = yield* workspace
				.read(path)
				.pipe(Effect.orElseSucceed((): string | undefined => undefined));
			const name =
				text === undefined
					? yield* packageOf(directory)
					: readManifest(withoutByteOrderMark(text))?.name;

			if (inside !== undefined && text !== undefined) files.set(inside, text);

			packages.set(directory, name);

			return name;
		});

	/**
	 * Whether a callee is the function `name` exported by deltafold or this package. The
	 * compiler can bundle the function under another name, so this checks each alias on the
	 * way to it.
	 */
	const isOwn = (source: Source, callee: Expression, name: string) =>
		Effect.gen(function* () {
			const reference = referenceName(callee);
			let symbol = reference === undefined ? undefined : yield* symbolAt(source, reference);

			while (symbol !== undefined) {
				const current: Symbol = symbol;
				const [handle] = current.declarations;

				if (handle === undefined) return false;

				const owner = yield* packageOf(handle.path);

				if (owner === corePackage || owner === PackageConfig.name)
					return current.name === name && definingKinds.has(handle.kind);

				symbol = yield* nextAlias(source, current);
			}

			return false;
		});

	/**
	 * Whether a `make` call reaches this package's or deltafold's own `make`, directly or
	 * through a factory that `define` returned. A matching type is not enough, because a
	 * handwritten factory can have it too.
	 */
	const isOwnMake = (source: Source, callee: Expression): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			const target = unwrap(callee);

			if (yield* isOwn(source, target, "make")) return true;

			if (isPropertyAccessExpression(target) && target.name.text === "make") {
				const factory = yield* valueOf(source, target.expression);

				if (
					isCallExpression(factory.expression) &&
					(yield* isOwn(factory.source, unwrap(factory.expression.expression), "define"))
				)
					return true;
			}

			const value = yield* valueOf(source, target);

			return value.expression === target
				? false
				: yield* isOwnMake(value.source, value.expression);
		});

	return {
		pathOf,
		accept,
		load,
		symbolAt,
		aliased,
		constantOf,
		declarationOf,
		valueOf,
		stringOf,
		literalPropertyOf,
		packageOf,
		isOwn,
		isOwnMake,
	};
};

export type Reader = ReturnType<typeof makeReader>;
