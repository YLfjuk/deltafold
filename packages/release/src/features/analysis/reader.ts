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
	isExportDeclaration,
	isExportSpecifier,
	isIdentifier,
	isImportClause,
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
import type { Location } from "./contract.ts";
import { SourceChanged } from "./evidence.ts";
import type { ModuleMap } from "./module-map.ts";
import { readModuleMap, targetsOf } from "./module-map.ts";
import { literalText, memberAccess, propertyOf, repeatedNames, spanOf, unwrap } from "./syntax.ts";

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

type Package = { readonly directory: string; readonly manifest: ModuleMap | undefined };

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
/** The specifiers that give the factories, with the package that owns each one. */
const publicModules = new Map([
	[corePackage, corePackage],
	[`${corePackage}/release`, corePackage],
	[PackageConfig.name, PackageConfig.name],
]);
const changeNamespaces = ["Change", "ReleaseChange"];

const withoutExtension = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");

const namespaceKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.ModuleDeclaration,
	SyntaxKind.SourceFile,
]);

// `SymbolFlags.Value` and `SymbolFlags.Alias`. Importing the enum would load the compiler API.
const valueFlags = 111551;
const aliasFlag = 2097152;

export const isAlias = (symbol: Symbol) => (symbol.flags & aliasFlag) !== 0;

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

/** Whether an import or a re-export passes on only a type. */
const isTypeOnlyAlias = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (
			(isImportSpecifier(current) ||
				isExportSpecifier(current) ||
				isExportDeclaration(current)) &&
			current.isTypeOnly
		)
			return true;

		if (isImportClause(current) && current.phaseModifier === SyntaxKind.TypeKeyword)
			return true;
	}

	return false;
};

/** The export that an import or a re-export takes from its module. */
const exportNameOf = (node: Node) => {
	if (isImportClause(node)) return "default";

	return isImportSpecifier(node) || isExportSpecifier(node)
		? (node.propertyName ?? node.name).text
		: undefined;
};

const sourceHandleOf = (symbol: Symbol) =>
	symbol.declarations.find(({ kind }) => kind === SyntaxKind.SourceFile);

const listedMember = (source: Source, namespace: Symbol, name: string) =>
	Effect.map(
		ask(() => source.project.checker.getExportsOfModule(namespace)),
		(members) => members.find((member) => member.name === name),
	);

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
	const packages = new Map<string, Package | undefined>();
	const repeated = new WeakMap<SourceFile, ReadonlySet<string>>();
	/** The public modules of deltafold and this package that sources import, by project. */
	const entries = new Map<Project, Map<number, Symbol>>();
	const exportedValues = new Map<Project, Map<string, ReadonlyArray<Symbol>>>();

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

	/**
	 * Remembers a public module of deltafold or this package, which holds the genuine
	 * factories. An alias can give another file the same specifier, so the package's own
	 * manifest must map the specifier to the module.
	 */
	const recordEntry = (source: Source, specifier: string, module: Symbol) =>
		Effect.gen(function* () {
			const owner = publicModules.get(specifier);
			const handle = sourceHandleOf(module);

			if (owner === undefined || handle === undefined) return;

			const found = yield* packageAt(handle.path);

			if (found?.manifest?.name !== owner) return;

			const file = withoutExtension(workspace.canonical(handle.path));
			const isEntry = targetsOf(found.manifest, specifier).some(
				(target) =>
					withoutExtension(
						workspace.canonical(`${found.directory}/${target.replace(/^\.\//, "")}`),
					) === file,
			);

			if (!isEntry) return;

			const known = entries.get(source.project) ?? new Map<number, Symbol>();
			known.set(module.id, module);
			entries.set(source.project, known);
		});

	/**
	 * What a module exports under its own names, and the modules of its `export *`. The
	 * compiler skips these modules, but they decide what a name means, so they are evidence.
	 */
	const exportsOf = (source: Source, module: Symbol) =>
		Effect.gen(function* () {
			const { checker, program } = source.project;
			const handle = sourceHandleOf(module);
			const file =
				handle === undefined
					? undefined
					: yield* ask(() => program.getSourceFileByPath(handle.path));

			if (file === undefined) return undefined;

			yield* accept(source.project, file);

			if (file.fileName.endsWith(".json")) return undefined;

			const own = yield* ask(() => module.getExports());
			const stars: Array<{
				readonly module: Symbol | undefined;
				readonly typeOnly: boolean;
			}> = [];

			for (const statement of file.statements) {
				if (!isExportDeclaration(statement) || statement.exportClause !== undefined)
					continue;

				const specifier = moduleSpecifierOf(statement);

				if (specifier === undefined) continue;

				const target = yield* ask(() => checker.getSymbolAtLocation(specifier));

				if (target !== undefined) yield* recordEntry(source, specifier.text, target);

				stars.push({ module: target, typeOnly: statement.isTypeOnly });
			}

			return {
				path: file.path,
				find: (name: string) => [...own.values()].find((symbol) => symbol.name === name),
				stars,
			};
		});

	/** Records the modules that `export *` puts between a module and a name. */
	const recordStars = (source: Source, module: Symbol, name: string) =>
		Effect.gen(function* () {
			const seen = new Set<number>();
			const queue = [module];

			for (const current of queue) {
				if (seen.has(current.id)) continue;

				seen.add(current.id);
				const exported = yield* exportsOf(source, current);

				if (exported === undefined || exported.find(name) !== undefined) continue;

				queue.push(...exported.stars.flatMap((star) => star.module ?? []));
			}
		});

	/** An import or a re-export, with the module it names. */
	const aliasOf = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const [handle] = symbol.declarations;

			if (handle === undefined || !isAlias(symbol)) return undefined;

			// A barrel on the way decides what the name means, so it is evidence too.
			const node = (yield* nodeOf(source, handle))?.node;

			if (node === undefined) return undefined;

			const specifier = moduleSpecifierOf(node);

			if (specifier === undefined) return { node, module: undefined };

			const module = yield* ask(() => source.project.checker.getSymbolAtLocation(specifier));

			if (module !== undefined) yield* recordEntry(source, specifier.text, module);

			return { node, module };
		});

	const nextAlias = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const alias = yield* aliasOf(source, symbol);

			if (alias === undefined) return undefined;

			const name = exportNameOf(alias.node);

			if (alias.module !== undefined && name !== undefined)
				yield* recordStars(source, alias.module, name);

			return yield* ask(() => source.project.checker.getImmediateAliasedSymbol(symbol));
		});

	/** Whether the module that declares a symbol gives its name to something else too. */
	const isAmbiguous = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const [handle] = symbol.declarations;

			if (
				handle === undefined ||
				(!isAlias(symbol) && handle.kind !== SyntaxKind.VariableDeclaration)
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

	/**
	 * Like `chainOf`, but it follows what the program loads instead of what the compiler
	 * picks. It is empty when a step passes on only a type, and when two `export *` give a
	 * name different values.
	 */
	const valueChainOf = (
		source: Source,
		symbol: Symbol,
		visiting: ReadonlySet<number> = new Set(),
	): Effect.Effect<ReadonlyArray<Symbol>, Failure> =>
		Effect.gen(function* () {
			if (visiting.has(symbol.id) || (yield* isAmbiguous(source, symbol))) return [];

			const alias = yield* aliasOf(source, symbol);

			if (alias === undefined) return (symbol.flags & valueFlags) === 0 ? [] : [symbol];

			if (isTypeOnlyAlias(alias.node)) return [];

			const next = new Set(visiting).add(symbol.id);
			const name = exportNameOf(alias.node);
			const exported =
				alias.module === undefined || name === undefined
					? undefined
					: yield* exportedValue(source, alias.module, name, next);
			const rest =
				exported ??
				(yield* valueChainOf(
					source,
					yield* ask(() => source.project.checker.getImmediateAliasedSymbol(symbol)).pipe(
						Effect.map((target) => target ?? symbol),
					),
					next,
				));

			return rest.length === 0 ? [] : [symbol, ...rest];
		});

	/**
	 * The symbols from an exported name to its value. It gives `undefined` when only the
	 * compiler can tell, as for an ambient module, a JSON file, or `export =`.
	 */
	const exportedValue = (
		source: Source,
		module: Symbol,
		name: string,
		visiting: ReadonlySet<number>,
	): Effect.Effect<ReadonlyArray<Symbol> | undefined, Failure> =>
		Effect.gen(function* () {
			const known =
				exportedValues.get(source.project) ?? new Map<string, ReadonlyArray<Symbol>>();
			exportedValues.set(source.project, known);
			const key = `${module.id}:${name}`;
			const cached = known.get(key);

			if (cached !== undefined) return cached;

			const values = new Map<number, ReadonlyArray<Symbol>>();
			const seen = new Set<string>();
			const queue = [module];
			let resolved = true;

			for (const current of queue) {
				const exported = yield* exportsOf(source, current);

				if (exported === undefined || exported.find("export=") !== undefined) {
					if (current === module) return undefined;

					resolved = false;
					continue;
				}

				if (seen.has(exported.path)) continue;

				seen.add(exported.path);
				const own = exported.find(name);
				const chain = own === undefined ? [] : yield* valueChainOf(source, own, visiting);
				const value = chain.at(-1);

				if (value !== undefined) {
					values.set(value.id, chain);
					continue;
				}

				// A type of the same name does not exist when the program runs.
				for (const star of name === "default" ? [] : exported.stars) {
					if (star.typeOnly) continue;

					if (star.module === undefined) resolved = false;
					else queue.push(star.module);
				}
			}

			const [chain, ...others] = values.values();

			if (chain === undefined || others.length > 0 || !resolved) return [];

			known.set(key, chain);

			return chain;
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
			const exported = yield* exportedValue(source, namespace, name, new Set());

			if (exported !== undefined) return exported;

			const member = yield* listedMember(source, namespace, name);

			return member === undefined ? undefined : yield* valueChainOf(source, member);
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
	 * Follows an imported name and the members that code reads from it. `missing` means that
	 * one of them has no value, and `whole` that code uses a workspace module as an object, so
	 * its members are unknown.
	 */
	const follow = (source: Source, reference: Identifier, isValue: boolean) =>
		Effect.gen(function* () {
			const symbols: Array<Symbol> = [];
			const start = isValue ? undefined : yield* symbolAt(source, reference);
			let chain: ReadonlyArray<Symbol> | undefined = isValue
				? yield* resolve(source, reference)
				: yield* start === undefined ? Effect.succeed([]) : chainOf(source, start);
			let object: Node = reference;

			for (;;) {
				symbols.push(...chain);
				const symbol: Symbol | undefined = chain.at(-1);

				if (symbol === undefined) return { symbols, missing: isValue, whole: false };

				if (!isNamespace(symbol)) return { symbols, missing: false, whole: false };

				const access = memberAccess(object);

				if (access === undefined) {
					const path = sourceHandleOf(symbol)?.path;
					const whole =
						path !== undefined && !path.endsWith(".json") && pathOf(path) !== undefined;

					return { symbols, missing: false, whole: isValue && whole };
				}

				if (isValue) {
					chain = yield* memberOf(source, symbol, access.name);
				} else {
					const member = yield* listedMember(source, symbol, access.name);
					yield* recordStars(source, symbol, access.name);
					chain = member === undefined ? undefined : yield* chainOf(source, member);
				}

				// `export =` hides members from the module.
				if (chain === undefined) return { symbols, missing: false, whole: false };

				object = access.node;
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

	/** The nearest package that contains a file. */
	const packageAt = (absolutePath: string): Effect.Effect<Package | undefined> =>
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
			const found =
				text === undefined
					? yield* packageAt(directory)
					: { directory, manifest: readModuleMap(withoutByteOrderMark(text)) };

			if (inside !== undefined && text !== undefined) files.set(inside, text);

			packages.set(directory, found);

			return found;
		});

	const packageOf = (absolutePath: string) =>
		Effect.map(packageAt(absolutePath), (found) =>
			typeof found?.manifest?.name === "string" ? found.manifest.name : undefined,
		);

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
		follow,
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
