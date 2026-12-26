import { Effect, Schema } from "effect";
import type {
	Declaration,
	Expression,
	Identifier,
	Node,
	ObjectLiteralExpression,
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
	isLiteralTypeNode,
	isClassDeclaration,
	isEnumDeclaration,
	isExternalModuleReference,
	isFunctionDeclaration,
	isImportEqualsDeclaration,
	isModuleDeclaration,
	isStringLiteralLikeNode,
	isVariableStatement,
	SyntaxKind,
} from "typescript/ast";
import type { NodeHandle, Project, Symbol, Type } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import * as PackageConfig from "../../configs/package.ts";
import { ReleaseSource } from "../workspace/index.ts";
import type { Location } from "./contract.ts";
import { SourceChanged } from "./evidence.ts";
import { loadsOf } from "./loads.ts";
import type { ModuleMap } from "./module-map.ts";
import { readModuleMap, targetsOf } from "./module-map.ts";
import {
	isRelative,
	literalText,
	memberAccess,
	memberOfAccess,
	propertyOf,
	repeatedNames,
	spanOf,
	unwrap,
} from "./syntax.ts";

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

/** An import by a workspace module. `path` is absent when nothing resolves the specifier. */
type Dependency = {
	readonly from: string;
	readonly specifier: string;
	readonly path: string | undefined;
};

/**
 * The symbols from a name to its value. An `erased` name does not exist when the program
 * runs. An `invalid` one stops the program or has no certain value.
 */
type Link = ReadonlyArray<Symbol> | "erased" | "invalid";

type Evaluated =
	| { readonly kind: "namespace"; readonly source: Source; readonly symbol: Symbol }
	| {
			readonly kind: "object";
			readonly source: Source;
			readonly object: ObjectLiteralExpression;
	  }
	| { readonly kind: "missing" | "other" };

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

/** A target of a manifest, and the declarations that describe it when it is compiled. */
const withDeclarations = (target: string) => {
	const [, stem, format] = /^(.*)\.([cm]?)jsx?$/.exec(target) ?? [];

	return stem === undefined ? [target] : [target, `${stem}.d.${format ?? ""}ts`];
};

const typeKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.InterfaceDeclaration,
	SyntaxKind.TypeAliasDeclaration,
]);

const namespaceKinds: ReadonlySet<SyntaxKind> = new Set([
	SyntaxKind.ModuleDeclaration,
	SyntaxKind.SourceFile,
]);

// `SymbolFlags.Value` and `SymbolFlags.Alias`. Importing the enum would load the compiler API.
const valueFlags = 111551;
const aliasFlag = 2097152;

const isAlias = (symbol: Symbol) => (symbol.flags & aliasFlag) !== 0;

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
		let specifier: Node | undefined;

		if (isImportDeclaration(current) || isExportDeclaration(current))
			specifier = current.moduleSpecifier;
		else if (isImportEqualsDeclaration(current))
			specifier = isExternalModuleReference(current.moduleReference)
				? current.moduleReference.expression
				: undefined;
		else continue;

		return specifier !== undefined && isStringLiteral(specifier) ? specifier : undefined;
	}

	return undefined;
};

/** Whether an import or a re-export passes on only a type. */
const isTypeOnlyAlias = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (
			(isImportSpecifier(current) ||
				isImportEqualsDeclaration(current) ||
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

/** Whether an import disappears before the program runs. */
const isErasedImport = ({ parent }: Node) =>
	isLiteralTypeNode(parent) ||
	(isImportDeclaration(parent) &&
		parent.importClause?.phaseModifier === SyntaxKind.TypeKeyword) ||
	(isExportDeclaration(parent) && parent.isTypeOnly) ||
	(isExternalModuleReference(parent) &&
		isImportEqualsDeclaration(parent.parent) &&
		parent.parent.isTypeOnly);

/** Whether `declare` describes a value that another program must supply. */
const isAmbient = (node: Node) => {
	for (let current = node; current.kind !== SyntaxKind.SourceFile; current = current.parent) {
		if (
			(isVariableStatement(current) ||
				isFunctionDeclaration(current) ||
				isClassDeclaration(current) ||
				isEnumDeclaration(current) ||
				isModuleDeclaration(current)) &&
			current.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword) === true
		)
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
	const dependencies = new Map<Project, Map<string, ReadonlyArray<Dependency>>>();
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

			const file = workspace.canonical(handle.path);
			const isEntry = targetsOf(found.manifest, specifier)
				.flatMap(withDeclarations)
				.some(
					(target) =>
						workspace.canonical(`${found.directory}/${target.replace(/^\.\//, "")}`) ===
						file,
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

	/** The modules that `export *` puts between a module and a name, with both ends. */
	const starsTo = (source: Source, module: Symbol, name: string) =>
		Effect.gen(function* () {
			const found: Array<string> = [];
			const seen = new Set<number>();
			const queue: Array<{ readonly module: Symbol; readonly trail: ReadonlyArray<string> }> =
				[{ module, trail: [] }];

			for (const { module: current, trail } of queue) {
				if (seen.has(current.id)) continue;

				seen.add(current.id);
				const exported = yield* exportsOf(source, current);

				if (exported === undefined) continue;

				const next = [...trail, exported.path];

				if (exported.find(name) !== undefined) found.push(...next);
				else
					queue.push(
						...exported.stars.flatMap((star) =>
							star.module === undefined ? [] : { module: star.module, trail: next },
						),
					);
			}

			return found;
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
	 * The symbols from a name to what it stands for, through imports and re-exports, and the
	 * files on the way. `symbols` is empty for a circular re-export and for a name that a
	 * module declares more than once.
	 */
	const chainOf = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			const chain = new Map<number, Symbol>();
			const paths: Array<string> = [];

			for (let current: Symbol | undefined = symbol; current !== undefined;) {
				if (chain.has(current.id) || (yield* isAmbiguous(source, current)))
					return { symbols: [], paths };

				chain.set(current.id, current);
				paths.push(...current.declarations.slice(0, 1).map(({ path }) => path));
				const alias = yield* aliasOf(source, current);

				if (alias === undefined) break;

				const name = exportNameOf(alias.node);

				if (alias.module !== undefined && name !== undefined)
					paths.push(...(yield* starsTo(source, alias.module, name)));

				const step: Symbol = current;
				current = yield* ask(() => source.project.checker.getImmediateAliasedSymbol(step));
			}

			return { symbols: [...chain.values()], paths };
		});

	/** The files that decide what a name and the members read from it mean as types. */
	const typePathsOf = (source: Source, reference: Identifier) =>
		Effect.gen(function* () {
			const paths: Array<string> = [];
			let symbol = yield* symbolAt(source, reference);
			let access = memberAccess(reference);

			while (symbol !== undefined) {
				const chain = yield* chainOf(source, symbol);
				paths.push(...chain.paths);
				const namespace = chain.symbols.at(-1);

				if (namespace === undefined || access === undefined || !isNamespace(namespace))
					break;

				const { name, node } = access;
				paths.push(...(yield* starsTo(source, namespace, name)));
				symbol = yield* listedMember(source, namespace, name);
				access = memberAccess(node);
			}

			return paths;
		});

	/** Whether a symbol exists when the program runs, and not only for the compiler. */
	const hasValue = (source: Source, symbol: Symbol) =>
		Effect.gen(function* () {
			if ((symbol.flags & valueFlags) === 0) return false;

			for (const handle of symbol.declarations) {
				if (handle.kind === SyntaxKind.SourceFile) return true;

				if (typeKinds.has(handle.kind)) continue;

				if (pathOf(handle.path) === undefined || isDeclarationFile(handle.path))
					return true;

				const node = yield* ask(() => handle.resolve(source.project));

				if (node === undefined || !isAmbient(node)) return true;
			}

			return symbol.declarations.length === 0;
		});

	/** Follows one name for `valueChainOf`. */
	const link = (
		source: Source,
		symbol: Symbol,
		visiting: ReadonlySet<number>,
	): Effect.Effect<Link, Failure> =>
		Effect.gen(function* () {
			if (visiting.has(symbol.id) || (yield* isAmbiguous(source, symbol))) return "invalid";

			const alias = yield* aliasOf(source, symbol);

			if (alias === undefined) return (yield* hasValue(source, symbol)) ? [symbol] : "erased";

			if (isTypeOnlyAlias(alias.node)) return "erased";

			// `import name = object.member` can pass through a type-only name.
			if (isImportEqualsDeclaration(alias.node) && alias.module === undefined)
				return "invalid";

			const next = new Set(visiting).add(symbol.id);
			const name = exportNameOf(alias.node);
			const exported =
				alias.module === undefined || name === undefined
					? undefined
					: yield* exportedValue(source, alias.module, name, next);

			if (exported !== undefined)
				return exported.length === 0 ? "invalid" : [symbol, ...exported];

			const target = yield* ask(() =>
				source.project.checker.getImmediateAliasedSymbol(symbol),
			);
			const rest = target === undefined ? "invalid" : yield* link(source, target, next);

			return typeof rest === "string" ? "invalid" : [symbol, ...rest];
		});

	/**
	 * Like `chainOf`, but it follows what the program loads instead of what the compiler
	 * picks. It is empty when the name has no value, or not exactly one.
	 */
	const valueChainOf = (source: Source, symbol: Symbol) =>
		Effect.map(link(source, symbol, new Set()), (chain): ReadonlyArray<Symbol> =>
			typeof chain === "string" ? [] : chain,
		);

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

			for (const current of queue) {
				const exported = yield* exportsOf(source, current);

				if (exported === undefined || exported.find("export=") !== undefined)
					return current === module ? undefined : [];

				if (seen.has(exported.path)) continue;

				seen.add(exported.path);
				const own = exported.find(name);
				const chain = own === undefined ? "erased" : yield* link(source, own, visiting);

				// A module's own export hides `export *`, so a broken one has no substitute.
				if (chain === "invalid") return [];

				const value = chain === "erased" ? undefined : chain.at(-1);

				if (chain !== "erased" && value !== undefined) {
					values.set(value.id, chain);
					continue;
				}

				for (const star of name === "default" ? [] : exported.stars) {
					if (star.typeOnly) continue;

					if (star.module === undefined) return [];

					queue.push(star.module);
				}
			}

			const [chain, ...others] = values.values();

			if (chain === undefined || others.length > 0) return [];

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
				({ kind }) => !typeKinds.has(kind),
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

	/** The member `name` of what `evaluate` found. */
	const evaluateMember = (
		base: Evaluated,
		name: string,
		visited: ReadonlySet<Node>,
	): Effect.Effect<Evaluated, Failure> =>
		Effect.gen(function* () {
			if (base.kind === "object") {
				const field = propertyOf(base.object, name);

				return typeof field === "string"
					? { kind: "other" }
					: yield* evaluate(base.source, field, visited);
			}

			if (base.kind !== "namespace") return base;

			const chain = yield* memberOf(base.source, base.symbol, name);

			// `export =` hides members from the module.
			if (chain === undefined) return { kind: "other" };

			const symbol = chain.at(-1);

			if (symbol === undefined) return { kind: "missing" };

			if (isNamespace(symbol)) return { kind: "namespace", source: base.source, symbol };

			const constant = yield* constantOf(base.source, symbol);
			const initializer = constant?.declaration.initializer;

			return constant === undefined || initializer === undefined
				? { kind: "other" }
				: yield* evaluate(constant.source, initializer, visited);
		});

	/** Follows constants and object literals to a namespace or a name without a value. */
	const evaluate = (
		source: Source,
		expression: Expression,
		visited: ReadonlySet<Node> = new Set(),
	): Effect.Effect<Evaluated, Failure> =>
		Effect.gen(function* () {
			if (visited.has(expression)) return { kind: "other" };

			const next = new Set(visited).add(expression);
			const { expression: node, source: from } = yield* valueOf(source, expression);

			if (isObjectLiteralExpression(node))
				return { kind: "object", source: from, object: node };

			if (isIdentifier(node)) {
				const symbol = (yield* resolve(from, node)).at(-1);

				if (symbol === undefined) return { kind: "missing" };

				return isNamespace(symbol)
					? { kind: "namespace", source: from, symbol }
					: { kind: "other" };
			}

			const member = memberOfAccess(node);

			return member === undefined
				? { kind: "other" }
				: yield* evaluateMember(
						yield* evaluate(from, member.object, next),
						member.name,
						next,
					);
		});

	/**
	 * Follows a name and the members that code reads from it, also through constants.
	 * `missing` means that one of them has no value, and `whole` that code uses a workspace
	 * module as an object, so its members are unknown.
	 */
	const follow = (source: Source, reference: Identifier) =>
		Effect.gen(function* () {
			let found = yield* evaluate(source, reference);
			let access = memberAccess(reference);

			while (access !== undefined && found.kind !== "missing" && found.kind !== "other") {
				found = yield* evaluateMember(found, access.name, new Set());
				access = memberAccess(access.node);
			}

			const path =
				found.kind === "namespace" ? sourceHandleOf(found.symbol)?.path : undefined;

			return {
				missing: found.kind === "missing",
				whole: path !== undefined && !path.endsWith(".json") && pathOf(path) !== undefined,
			};
		});

	/** What a file loads when it runs. `path` is absent when the compiler cannot find it. */
	const importsFrom = (project: Project, fileName: string) =>
		Effect.gen(function* () {
			const source = yield* load(project, fileName);

			if (source === undefined || isDeclarationFile(fileName) || fileName.endsWith(".json"))
				return [];

			const { dynamic, required } = loadsOf(source.file);
			const specifiers = [
				...source.file.imports
					.filter(isStringLiteralLikeNode)
					.filter((node) => !isErasedImport(node)),
				...dynamic,
				...required.map(({ specifier }) => specifier),
			];

			return yield* Effect.forEach(specifiers, (specifier) =>
				Effect.map(
					ask(() =>
						project.program.getResolvedModuleFromModuleSpecifier(specifier, fileName),
					),
					(module) => ({ specifier: specifier.text, path: module?.resolvedFileName }),
				),
			);
		});

	/**
	 * Every workspace module that a module loads, directly or through others. A module cannot
	 * run when one of these is gone, whichever names it uses.
	 */
	const dependenciesOf = (project: Project, fileName: string) =>
		Effect.gen(function* () {
			const known = dependencies.get(project) ?? new Map<string, ReadonlyArray<Dependency>>();
			dependencies.set(project, known);
			const cached = known.get(fileName);

			if (cached !== undefined) return cached;

			const found: Array<Dependency> = [];
			const modules = new Set([fileName]);

			for (const module of modules) {
				const from = pathOf(module);

				if (from === undefined) continue;

				for (const { path, specifier } of yield* importsFrom(project, module)) {
					if (path !== undefined) {
						const target = pathOf(path);

						if (target === undefined) continue;

						found.push({ from, specifier, path: target });
						modules.add(path);
						continue;
					}

					// The compiler does not resolve what a TypeScript file requires.
					found.push({
						from,
						specifier,
						path: isRelative(specifier)
							? ReleaseSource.join(ReleaseSource.dirname(from), specifier)
							: undefined,
					});
				}
			}

			known.set(fileName, found);

			return found;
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
		typePathsOf,
		follow,
		dependenciesOf,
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
