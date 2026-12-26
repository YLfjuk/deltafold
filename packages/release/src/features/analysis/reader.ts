import { Effect, Schema } from "effect";
import type {
	Declaration,
	Expression,
	Identifier,
	Node,
	SourceFile,
	VariableDeclaration,
} from "typescript/ast";
import {
	isCallExpression,
	isElementAccessExpression,
	isExportDeclaration,
	isExportSpecifier,
	isIdentifier,
	isImportDeclaration,
	isImportSpecifier,
	isObjectLiteralExpression,
	isPropertyAccessExpression,
	isShorthandPropertyAssignment,
	isExpressionStatement,
	isStringLiteral,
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
import { literalText, propertyOf, repeatedNames, spanOf, unwrap } from "./syntax.ts";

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

type Value = {
	readonly source: Source;
	readonly expression: Expression;
	/** The constants on the way to the expression. */
	readonly visited: ReadonlySet<string>;
};

type Failure = AnalysisFailed | SourceChanged;

export const ask = <A>(request: () => Promise<A>) =>
	Effect.tryPromise({ try: request, catch: (cause) => new AnalysisFailed({ cause }) });

const withoutByteOrderMark = (text: string) => (text.startsWith("\uFEFF") ? text.slice(1) : text);

export const isDeclarationFile = (path: string) => /\.d\.[cm]?ts$/.test(path);

export const openSources = (
	workspace: TypeScript.Workspace,
	texts: Iterable<readonly [path: string, text: string]>,
) =>
	workspace.open(
		Array.from(texts, ([path, text]) => ({ path, text: withoutByteOrderMark(text) })),
	);

export const locationOf = ({ file, path }: Source, node: Node): Location => ({
	path: path ?? file.fileName,
	span: spanOf(file, node.getStart(file), node.end),
});

const literalTypeValue = (type: Type) =>
	"value" in type && typeof type.value === "string" ? type.value : undefined;

const corePackage = "deltafold";
const changeNamespaces = ["Change", "ReleaseChange"];

const aliasKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.ExportSpecifier,
	SyntaxKind.ImportClause,
	SyntaxKind.ImportSpecifier,
	SyntaxKind.NamespaceExport,
	SyntaxKind.NamespaceImport,
]);

const namespaceKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.ModuleDeclaration,
	SyntaxKind.SourceFile,
]);

// `SymbolFlags.Value`. Importing the enum would load the compiler API.
const valueFlags = 111551;

const symbolAt = (source: Source, node: Node) => {
	const { checker } = source.project;
	const { parent } = node;

	return isShorthandPropertyAssignment(parent) && parent.name === node
		? ask(() => checker.getShorthandAssignmentValueSymbol(parent))
		: ask(() => checker.getSymbolAtLocation(node));
};

const isNamespace = (symbol: Symbol) =>
	symbol.declarations.some(({ kind }) => namespaceKinds.has(kind));

/** The module that an import or a re-export names, when `node` is part of one. */
const moduleSpecifierOf = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (!isImportDeclaration(current) && !isExportDeclaration(current)) continue;

		const { moduleSpecifier } = current;

		return moduleSpecifier !== undefined && isStringLiteral(moduleSpecifier)
			? moduleSpecifier
			: undefined;
	}

	return undefined;
};

type MemberAccess = { readonly expression: Expression; readonly name: string };

/** The member that an expression reads from `object`. */
const memberAccess = (object: Expression): MemberAccess | undefined => {
	const { parent } = object;

	if (isPropertyAccessExpression(parent) && parent.expression === object)
		return { expression: parent, name: parent.name.text };

	if (!isElementAccessExpression(parent) || parent.expression !== object) return undefined;

	const name = literalText(parent.argumentExpression);

	return name === undefined ? undefined : { expression: parent, name };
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
	const repeated = new WeakMap<SourceFile, ReadonlySet<string>>();
	/** The modules of deltafold and this package that sources import, by project. */
	const entries = new Map<Project, Map<number, Symbol>>();
	const forwards = new Map<Project, Map<string, boolean>>();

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

	/** Remembers a module of deltafold or this package, which holds the genuine factories. */
	const recordEntry = (source: Source, specifier: string, module: Symbol) =>
		Effect.gen(function* () {
			const owner = [corePackage, PackageConfig.name].find(
				(name) => specifier === name || specifier.startsWith(`${name}/`),
			);
			const [handle] = module.declarations;

			if (owner === undefined || handle === undefined) return;

			if ((yield* packageOf(handle.path)) !== owner) return;

			const known = entries.get(source.project) ?? new Map<number, Symbol>();
			known.set(module.id, module);
			entries.set(source.project, known);
		});

	/**
	 * Whether a module exports `name` as a value. The compiler skips the modules between an
	 * `export *` and the declaration, so this visits them. They decide what the name means,
	 * so they are evidence, and an `export type *` among them drops the value.
	 */
	const exportsValue = (source: Source, module: Symbol, name: string) =>
		Effect.gen(function* () {
			const { checker, program } = source.project;
			const known = forwards.get(source.project) ?? new Map<string, boolean>();
			forwards.set(source.project, known);
			const cached = known.get(`${module.id}:${name}`);

			if (cached !== undefined) return cached;

			const seen = new Set<string>();
			const queue = [{ module, typeOnly: false }];
			let value = false;

			for (const { module: current, typeOnly } of queue) {
				const handle = current.declarations.find(
					({ kind }) => kind === SyntaxKind.SourceFile,
				);
				const key = `${handle?.path}:${typeOnly}`;

				if (seen.has(key)) continue;

				seen.add(key);
				const exported = yield* ask(() => current.getExports());
				const explicit = [...exported.values()].some((symbol) => symbol.name === name);
				const file =
					handle === undefined
						? undefined
						: yield* ask(() => program.getSourceFileByPath(handle.path));

				if (file !== undefined) yield* accept(source.project, file);

				// An ambient module has no file to follow.
				if (explicit || file === undefined) {
					value ||= !typeOnly;
					continue;
				}

				for (const statement of file.statements) {
					if (!isExportDeclaration(statement) || statement.exportClause !== undefined)
						continue;

					const specifier = moduleSpecifierOf(statement);

					if (specifier === undefined) continue;

					const target = yield* ask(() => checker.getSymbolAtLocation(specifier));

					if (target === undefined) continue;

					yield* recordEntry(source, specifier.text, target);
					queue.push({ module: target, typeOnly: typeOnly || statement.isTypeOnly });
				}
			}

			known.set(`${module.id}:${name}`, value);

			return value;
		});

	const nextAlias = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const { checker } = source.project;
			const [handle] = symbol.declarations;

			if (handle === undefined || !aliasKinds.has(handle.kind)) return undefined;

			// A barrel on the way decides what the name means, so it is evidence too.
			const node = (yield* nodeOf(source, handle))?.node;
			const specifier = node === undefined ? undefined : moduleSpecifierOf(node);
			const module =
				specifier === undefined
					? undefined
					: yield* ask(() => checker.getSymbolAtLocation(specifier));

			if (node !== undefined && specifier !== undefined && module !== undefined) {
				yield* recordEntry(source, specifier.text, module);

				if (isImportSpecifier(node) || isExportSpecifier(node))
					yield* exportsValue(source, module, (node.propertyName ?? node.name).text);
			}

			return yield* ask(() => checker.getImmediateAliasedSymbol(symbol));
		});

	/** Whether the module that declares a symbol gives its name to something else too. */
	const isAmbiguous = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const [handle] = symbol.declarations;

			if (
				handle === undefined ||
				(!aliasKinds.has(handle.kind) && handle.kind !== SyntaxKind.VariableDeclaration)
			)
				return false;

			const file = yield* ask(() => source.project.program.getSourceFileByPath(handle.path));

			if (file === undefined || pathOf(file.fileName) === undefined) return false;

			const found = repeated.get(file) ?? repeatedNames(file);
			repeated.set(file, found);

			return found.has(symbol.name);
		});

	/**
	 * The symbols from a name to what it stands for, through imports and re-exports. It is
	 * empty for a circular re-export and for a name that a module declares more than once.
	 */
	const chainOf = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const chain = new Map<number, Symbol>();

			for (let current: Symbol | undefined = symbol; current !== undefined;) {
				if (chain.has(current.id) || (yield* isAmbiguous(source, current))) return [];

				chain.set(current.id, current);
				current = yield* nextAlias(source, current);
			}

			return [...chain.values()];
		});

	/** Like `chainOf`, but empty when a step imports or exports only a type. */
	const valueChainOf = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const chain = yield* chainOf(source, symbol);
			const flags = yield* ask(() => source.project.checker.getSymbolFlags(symbol, true));

			return (flags & valueFlags) === 0 ? [] : chain;
		});

	const nodeOf = (source: Source, handle: NodeHandle<Declaration>) =>
		Effect.gen(function* () {
			const node = yield* ask(() => handle.resolve(source.project));

			if (node === undefined) return undefined;

			return { source: yield* accept(source.project, node.getSourceFile()), node };
		});

	/** The `const` that a symbol declares. */
	const constantOf = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const [handle, ...others] = symbol.declarations.filter(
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

	/** The namespace that an expression evaluates to. An object with the same type is not one. */
	const namespaceOf = (
		source: Source,
		expression: Expression,
		visited: ReadonlySet<string>,
	): Effect.Effect<Symbol | undefined, Failure> =>
		Effect.gen(function* () {
			const value = yield* valueOf(source, expression, visited);
			const symbol = (yield* resolve(value.source, value.expression, value.visited)).at(-1);

			return symbol !== undefined && isNamespace(symbol) ? symbol : undefined;
		});

	/** The symbols from a member of a namespace to its value, if the namespace has it. */
	const memberOf = (source: Source, namespace: Symbol, name: string) =>
		Effect.gen(function* () {
			const members = yield* ask(() => source.project.checker.getExportsOfModule(namespace));
			const member = members.find((candidate) => candidate.name === name);

			if (member === undefined) return undefined;

			return (yield* exportsValue(source, namespace, name))
				? yield* valueChainOf(source, member)
				: [];
		});

	/**
	 * The symbols from a reference to the value it reads. The type checker finds a member
	 * through the type of its object, which another object can share, so this finds it in the
	 * namespace that the object expression evaluates to.
	 */
	const resolve = (
		source: Source,
		expression: Expression,
		visited: ReadonlySet<string> = new Set(),
	): Effect.Effect<ReadonlyArray<Symbol>, Failure> =>
		Effect.gen(function* () {
			const node = unwrap(expression);

			if (isIdentifier(node)) {
				const symbol = yield* symbolAt(source, node);

				return symbol === undefined ? [] : yield* valueChainOf(source, symbol);
			}

			if (!isPropertyAccessExpression(node)) return [];

			const namespace = yield* namespaceOf(source, node.expression, visited);

			return namespace === undefined
				? []
				: ((yield* memberOf(source, namespace, node.name.text)) ?? []);
		});

	/**
	 * Whether an imported name, or a member read from it, is only a type. A member that the
	 * namespace does not list is not reported, because `export =` hides members.
	 */
	const lacksValue = (source: Source, reference: Identifier) =>
		Effect.gen(function* () {
			let chain: ReadonlyArray<Symbol> | undefined = yield* resolve(source, reference);
			let object: Expression = reference;

			for (;;) {
				const symbol: Symbol | undefined = chain.at(-1);

				if (symbol === undefined) return true;

				const access: MemberAccess | undefined = isNamespace(symbol)
					? memberAccess(object)
					: undefined;

				if (access === undefined) return false;

				chain = yield* memberOf(source, symbol, access.name);

				if (chain === undefined) return false;

				object = access.expression;
			}
		});

	const declarationOf = (source: Source, expression: Expression, visited?: ReadonlySet<string>) =>
		Effect.gen(function* () {
			const symbol = (yield* resolve(source, expression, visited)).at(-1);

			return symbol === undefined ? undefined : yield* constantOf(source, symbol);
		});

	/**
	 * Follows constants to the expression that gives the value. It evaluates nothing.
	 * `visited` holds the constants that callers are following, so circular ones end.
	 */
	const valueOf = (
		source: Source,
		expression: Expression,
		visited: ReadonlySet<string> = new Set(),
	): Effect.Effect<Value, Failure> =>
		Effect.gen(function* () {
			const seen = new Set(visited);
			let current: Value = { source, expression: unwrap(expression), visited: seen };

			for (;;) {
				const declared = yield* declarationOf(current.source, current.expression, seen);
				const initializer = declared?.declaration.initializer;

				if (declared === undefined || initializer === undefined) return current;

				const key = `${declared.source.file.fileName}:${declared.declaration.pos}`;

				if (seen.has(key)) return current;

				seen.add(key);
				current = {
					source: declared.source,
					expression: unwrap(initializer),
					visited: seen,
				};
			}
		});

	/** The string an expression must have: a literal, a constant, or a JSON module's field. */
	const stringOf = (source: Source, expression: Expression) =>
		Effect.gen(function* () {
			const value = yield* valueOf(source, expression);
			const text = literalText(value.expression);

			if (text !== undefined || !isPropertyAccessExpression(value.expression)) return text;

			const { expression: object, name } = value.expression;
			const target = (yield* resolve(value.source, object)).at(-1);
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
	 * Whether a callee is the function `name` in one of these public namespaces of deltafold or
	 * this package. Another function of the same package can do anything, so the callee must
	 * lead to the same declaration as the public name.
	 */
	const isOwn = (
		source: Source,
		callee: Expression,
		namespaces: ReadonlyArray<string>,
		name: string,
	) =>
		Effect.gen(function* () {
			const target = (yield* resolve(source, callee)).at(-1);

			if (target === undefined) return false;

			for (const entry of entries.get(source.project)?.values() ?? []) {
				for (const namespace of namespaces) {
					const found = (yield* memberOf(source, entry, namespace))?.at(-1);

					if (found === undefined || !isNamespace(found)) continue;

					if ((yield* memberOf(source, found, name))?.at(-1)?.id === target.id)
						return true;
				}
			}

			return false;
		});

	/**
	 * Whether a `make` call reaches a public `make` for changes, directly or through a factory
	 * that `define` returned. A matching type is not enough, because a handwritten factory can
	 * have it too.
	 */
	const isOwnMake = (source: Source, callee: Expression): Effect.Effect<boolean, Failure> =>
		Effect.gen(function* () {
			const target = unwrap(callee);

			if (yield* isOwn(source, target, changeNamespaces, "make")) return true;

			if (isPropertyAccessExpression(target) && target.name.text === "make") {
				const { expression, source: from } = yield* valueOf(source, target.expression);

				if (
					isCallExpression(expression) &&
					(yield* isOwn(from, unwrap(expression.expression), changeNamespaces, "define"))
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
		chainOf,
		resolve,
		lacksValue,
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
