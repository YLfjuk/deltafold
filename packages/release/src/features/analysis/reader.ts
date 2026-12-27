import { Array as Arr, Effect, Order, Predicate, Schema } from "effect";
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
	isExternalModuleReference,
	isImportEqualsDeclaration,
	SyntaxKind,
} from "typescript/ast";
import type { NodeHandle, Project, Symbol, Type } from "typescript/async";

import type { TypeScript } from "@deltafold/typescript";
import * as PackageConfig from "../../configs/package.ts";
import { ReleaseSource } from "../workspace/index.ts";
import type { Location } from "./contract.ts";
import { besidesOf, readMapping, SourceChanged } from "./evidence.ts";
import type { ModuleMap } from "./module-map.ts";
import {
	packageNameOf,
	pathTargetsOf,
	putsAt,
	readableFrom,
	readModuleMap,
	withDeclarations,
} from "./module-map.ts";
import type { RuntimeFiles } from "./runtime-files.ts";
import { isWorkspacePath } from "./runtime-files.ts";
import {
	literalText,
	memberAccess,
	memberOfAccess,
	propertyOf,
	repeatedNames,
	spanOf,
	unwrap,
	isAmbient,
	isDeclarationFile,
	isTypeOnlyAlias,
	typeKinds,
	withoutByteOrderMark,
	isRelative,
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

/** What a lookup went through on the way to a value. */
type Route = {
	/** Whether an import could lead to another file. */
	isProven: boolean;
	/**
	 * The public modules of deltafold and this package, which hold the genuine factories. One is
	 * proven when an import can lead to no other file.
	 */
	readonly entries: Map<number, { readonly module: Symbol; readonly isProven: boolean }>;
};

const emptyRoute = (isProven: boolean): Route => ({ isProven, entries: new Map() });

type Package = {
	readonly directory: string;
	readonly manifest: ModuleMap | undefined;
	readonly text: string;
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

export type Failure = AnalysisFailed | SourceChanged;

export const ask = <A>(request: () => Promise<A>) =>
	Effect.tryPromise({ try: request, catch: (cause) => new AnalysisFailed({ cause }) });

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
export const makeReader = (
	workspace: TypeScript.Workspace,
	files: Map<string, string>,
	runtime: RuntimeFiles,
) => {
	const prefix = workspace.root.replace(/\/?$/, "/");
	const names = new Map<string, string>();
	const packages = new Map<string, Package | undefined>();
	const repeated = new WeakMap<SourceFile, ReadonlySet<string>>();
	const present = new Map<string, boolean>();
	const origins = new Map<string, ReadonlyArray<string>>();
	/** The manifest entries that map imports, by manifest and specifier. */
	const mappings = new Map<string, Map<string, string | undefined>>();
	let route = emptyRoute(true);
	const exportedValues = new Map<
		Project,
		Map<string, { readonly chain: ReadonlyArray<Symbol>; readonly route: Route }>
	>();

	for (const path of files.keys()) names.set(workspace.canonical(workspace.absolute(path)), path);

	/** Compiler paths can be case-folded, so this prefers the name analysis already uses. */
	const pathOf = (absolutePath: string) => {
		const key = workspace.canonical(absolutePath);

		if (!key.startsWith(workspace.canonical(prefix))) return undefined;

		const path = names.get(key) ?? absolutePath.slice(prefix.length);

		return path.split("/").includes("node_modules") ? undefined : path;
	};

	/** The path by which the workspace reads a file inside or outside its root. */
	const readableOf = (absolutePath: string) => {
		if (workspace.canonical(absolutePath).startsWith(workspace.canonical(prefix)))
			return absolutePath.slice(prefix.length);

		const up = workspace.root.split("/").filter((part) => part !== "").length;

		return `${"../".repeat(up)}${absolutePath.replace(/^[A-Za-z]:/, "").replace(/^\//, "")}`;
	};

	/**
	 * The workspace file that the compiler reads, also when it keeps the path of a link in
	 * `node_modules`.
	 */
	const localPathOf = (absolutePath: string) =>
		Effect.gen(function* () {
			const path = pathOf(absolutePath);

			if (path !== undefined || !absolutePath.includes("/node_modules/")) return path;

			const readable = readableOf(absolutePath);
			const real = yield* runtime.identify(readable);

			return real !== readable && isWorkspacePath(real) ? real : undefined;
		});

	/**
	 * The paths from which a module can load: the one that the compiler reads, which can go
	 * through a link, and the real one, from which Node starts.
	 */
	const originsOf = (absolutePath: string) =>
		Effect.gen(function* () {
			const known = origins.get(absolutePath);

			if (known !== undefined) return known;

			const found = yield* workspace
				.realPath(readableOf(absolutePath))
				.pipe(Effect.orElseSucceed(() => absolutePath));
			const real = /^(?:\/|[A-Za-z]:)/.test(found) ? found : workspace.absolute(found);
			const paths =
				workspace.canonical(real) === workspace.canonical(absolutePath)
					? [absolutePath]
					: [absolutePath, real];
			origins.set(absolutePath, paths);

			return paths;
		});

	const accept = (project: Project, file: SourceFile): Effect.Effect<Source, Failure> =>
		Effect.gen(function* () {
			const source = { path: pathOf(file.fileName), file, project };
			const path = yield* localPathOf(file.fileName);

			if (path === undefined) return source;

			if (source.path !== undefined) names.set(workspace.canonical(file.fileName), path);

			const known = files.get(path);
			const text =
				known ??
				(yield* workspace
					.read(path)
					.pipe(Effect.mapError(() => new SourceChanged({ paths: [path] }))));
			files.set(path, text);

			if (withoutByteOrderMark(text) !== file.text)
				return yield* new SourceChanged({ paths: [path] });

			return source;
		});

	/** Adds a file that the compiler did not read to the evidence. */
	const record = (path: string, text: string) => {
		if (!files.has(path)) files.set(path, text);
	};

	const load = (project: Project, fileName: string) =>
		Effect.gen(function* () {
			const file = yield* ask(() => project.program.getSourceFile(fileName));

			return file === undefined ? undefined : yield* accept(project, file);
		});

	/** Runs a lookup by itself, and gives what it went through. */
	const traced = <A, E, R>(lookup: Effect.Effect<A, E, R>) =>
		Effect.gen(function* () {
			const before = route;
			const own = emptyRoute(true);
			route = own;
			const value = yield* lookup;
			route = before;

			return { value, isProven: own.isProven, route: own };
		});

	/** Adds what a part of the current lookup went through. */
	const passThrough = ({ entries, isProven }: Route) => {
		route.isProven &&= isProven;

		for (const [id, entry] of entries)
			if (route.entries.get(id)?.isProven !== true) route.entries.set(id, entry);
	};

	/** The package that a file belongs to. A directory can have a manifest without a name. */
	const namedPackageAt = (path: string): Effect.Effect<Package | undefined> =>
		Effect.gen(function* () {
			const found = yield* packageAt(path);

			return found === undefined || found.manifest?.name !== undefined
				? found
				: yield* namedPackageAt(found.directory);
		});

	/** Remembers the entry of a manifest for a specifier, or that there is no manifest. */
	const recordMapping = (path: string, specifier: string, rule: string | undefined) =>
		mappings.set(path, (mappings.get(path) ?? new Map()).set(specifier, rule));

	/** Where Node finds a package in the nearest `node_modules`, before it follows a link. */
	const installedAt = (from: string, specifier: string) =>
		Effect.gen(function* () {
			let directory = from;

			while (directory.includes("/")) {
				directory = directory.slice(0, directory.lastIndexOf("/"));

				if (directory.endsWith("/node_modules")) continue;

				const candidate = `${directory}/node_modules/${packageNameOf(specifier)}`;
				const path = readableOf(`${candidate}/package.json`);
				const key = `${path} ${specifier}`;
				// Node also stops at a directory without a manifest, and at a file.
				const isPresent =
					present.get(key) ??
					((yield* Effect.isSuccess(workspace.realPath(readableOf(candidate)))) ||
						(yield* besidesOf(workspace, readableOf(candidate), specifier)).length > 0);
				present.set(key, isPresent);

				if (isPresent) return candidate;

				// A package that someone installs here later would load instead.
				recordMapping(path, specifier, undefined);
			}

			return undefined;
		});

	/**
	 * The directory of the package whose manifest maps a specifier, in the order of Node. Only
	 * the `paths` of a project can lead to a package that is not installed.
	 */
	const mapperOf = (from: string, specifier: string, module: string, isMapped: boolean) =>
		Effect.gen(function* () {
			const around = yield* packageAt(from);

			if (specifier.startsWith("#")) return around?.directory;

			const name = packageNameOf(specifier);

			// A package can import itself through its own `exports`.
			if (around?.manifest?.name === name && Predicate.isNotNullish(around.manifest.exports))
				return around.directory;

			const found = yield* installedAt(from, specifier);

			if (found !== undefined || !isMapped) return found;

			const owner = yield* namedPackageAt(module);

			return owner?.manifest?.name === name ? owner.directory : undefined;
		});

	/** Whether a relative path can load only the module that the compiler read for it. */
	const isSoleFile = (from: string, specifier: string, module: string) =>
		Effect.gen(function* () {
			const local = yield* localPathOf(module);

			if ((yield* localPathOf(from)) === undefined || local === undefined) {
				if (isDeclarationFile(module)) return true;

				const [expected] = (yield* originsOf(module)).slice(-1);

				for (const origin of yield* originsOf(from)) {
					const written = workspace.absolute(
						`${readableOf(origin.slice(0, origin.lastIndexOf("/") + 1))}${specifier}`,
					);
					const [target] = (yield* originsOf(written)).slice(-1);

					if (
						(yield* Effect.isSuccess(workspace.realPath(readableOf(written)))) &&
						(target === undefined ||
							expected === undefined ||
							workspace.canonical(target) !== workspace.canonical(expected))
					)
						return false;
				}

				return true;
			}

			// Another file can be beside the link, and also beside the real path.
			const { files: found, isMixed } = yield* runtime.resolve(readableOf(from), specifier, [
				local,
			]);
			const [loaded] = found;
			const key = workspace.canonical(workspace.absolute(local));

			return (
				loaded !== undefined &&
				isMixed !== true &&
				found.every(({ real }) => real === loaded.real) &&
				[loaded.path, loaded.real]
					.flatMap(withDeclarations)
					.some((path) => workspace.canonical(workspace.absolute(path)) === key)
			);
		});

	/** Whether a relative path leads to the module from the real path of `from` too. */
	const isMirrored = (from: string, real: string, specifier: string, module: string) =>
		Effect.gen(function* () {
			const [written, other] = [from, real].map((path) =>
				ReleaseSource.join(ReleaseSource.dirname(path), specifier),
			);

			if (written === undefined || other === undefined) return false;

			// The compiler can add an extension or an index, or take a source for its build.
			const added = ReleaseSource.relative(
				workspace.canonical(written),
				workspace.canonical(module),
			);
			const [target] = (yield* originsOf(ReleaseSource.join(other, added))).slice(-1);
			const [expected] = (yield* originsOf(module)).slice(-1);

			return (
				target !== undefined &&
				expected !== undefined &&
				workspace.canonical(target) === workspace.canonical(expected)
			);
		});

	/** Like `routeOf`, for an import that starts at exactly this path. */
	const routeFrom = (
		source: Source,
		from: string,
		specifier: string,
		module: Symbol,
	): Effect.Effect<Route> =>
		Effect.gen(function* () {
			const path = sourceHandleOf(module)?.path;

			// Nothing shows what loads for a `declare module`.
			if (path === undefined) return emptyRoute(false);

			const { project } = source;
			const config = project.configFileName;
			const targets = pathTargetsOf(
				project,
				config === undefined ? undefined : pathOf(config),
				specifier,
			);
			const [target, ...others] = targets;
			const real = (yield* originsOf(path)).at(-1) ?? path;
			// The compiler gives the path of a link or the real one, and a target can be either.
			const isMapped =
				targets.some((candidate) =>
					[path, real].some((file) => putsAt(candidate, readableOf(file))),
				) ||
				(yield* Effect.filter(targets.flatMap(readableFrom), runtime.exists)).length > 0;
			const written = yield* Effect.forEach(
				target === undefined ? [] : withDeclarations(target),
				(file) => originsOf(workspace.absolute(file)),
			);
			// A target without its exact extension can also lead to a file that a build adds.
			const agrees =
				!isMapped ||
				(others.length === 0 &&
					written
						.flat()
						.some((file) => workspace.canonical(file) === workspace.canonical(real)));
			const directory = yield* mapperOf(from, specifier, path, isMapped);

			if (directory === undefined)
				return emptyRoute(isMapped && agrees && !isDeclarationFile(path));

			const manifestPath = readableOf(`${directory}/package.json`);
			const found = yield* readMapping(workspace, manifestPath, specifier);

			if (found?.entry === undefined) return emptyRoute(false);

			recordMapping(manifestPath, specifier, found.rule);

			// Only `imports` can lead to another package, which Node looks for from the manifest.
			if (specifier.startsWith("#") && !/^[.#]/.test(found.entry)) {
				const next = yield* routeFrom(
					source,
					`${directory}/package.json`,
					found.entry,
					module,
				);

				return { ...next, isProven: next.isProven && found.isProven && agrees };
			}

			const loaded = yield* workspace
				.realPath(readableOf(path))
				.pipe(Effect.orElseSucceed(() => undefined));
			const isEntry =
				loaded !== undefined &&
				found.targets.some(
					(file) =>
						file !== undefined &&
						workspace.canonical(file) === workspace.canonical(loaded),
				);
			const isProven = isEntry && found.isProven && agrees;

			return {
				isProven,
				entries: new Map(
					isEntry && publicModules.get(specifier) === found.name
						? [[module.id, { module, isProven }]]
						: [],
				),
			};
		});

	/**
	 * Whether a specifier in `from` can lead to no other module than the one that the compiler
	 * found. The manifest that maps it must name one file, and `paths` must agree. A module
	 * behind a link can load from its own path or from its real one, so both must agree too.
	 * It also tells whether the specifier is one of the public modules that hold the factories.
	 */
	const routeOf = (source: Source, from: string, specifier: string, module: Symbol) =>
		Effect.gen(function* () {
			const path = sourceHandleOf(module)?.path;
			const [, real] = yield* originsOf(from);

			if (isRelative(specifier) && path !== undefined)
				return emptyRoute(
					(yield* isSoleFile(from, specifier, path)) &&
						(real === undefined || (yield* isMirrored(from, real, specifier, path))),
				);

			const own = yield* routeFrom(source, from, specifier, module);

			if (real === undefined) return own;

			const { isProven } = yield* routeFrom(source, real, specifier, module);

			return {
				isProven: own.isProven && isProven,
				entries: new Map(
					Array.from(own.entries, ([id, entry]) => [
						id,
						{ ...entry, isProven: entry.isProven && isProven },
					]),
				),
			};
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
				readonly route: Route | undefined;
			}> = [];

			for (const statement of file.statements) {
				if (!isExportDeclaration(statement) || statement.exportClause !== undefined)
					continue;

				const specifier = moduleSpecifierOf(statement);

				if (specifier === undefined) continue;

				const target = yield* ask(() => checker.getSymbolAtLocation(specifier));

				stars.push({
					module: target,
					typeOnly: statement.isTypeOnly,
					route:
						target === undefined
							? undefined
							: yield* routeOf(source, file.fileName, specifier.text, target),
				});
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

			if (specifier === undefined) return { node, module: undefined, route: undefined };

			const module = yield* ask(() => source.project.checker.getSymbolAtLocation(specifier));

			return {
				node,
				module,
				route:
					module === undefined
						? undefined
						: yield* routeOf(
								source,
								node.getSourceFile().fileName,
								specifier.text,
								module,
							),
			};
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

			if (file === undefined || (yield* localPathOf(file.fileName)) === undefined)
				return false;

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

				if (
					isDeclarationFile(handle.path) ||
					(yield* localPathOf(handle.path)) === undefined
				)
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

			if (alias.route !== undefined) passThrough(alias.route);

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
	const readExportedValue = (
		source: Source,
		module: Symbol,
		name: string,
		visiting: ReadonlySet<number>,
	): Effect.Effect<ReadonlyArray<Symbol> | undefined, Failure> =>
		Effect.gen(function* () {
			const values = new Map<number, ReadonlyArray<Symbol>>();
			const seen = new Set<string>();
			const queue: Array<{ readonly module: Symbol; readonly entries: Route["entries"] }> = [
				{ module, entries: new Map() },
			];

			for (const { entries, module: current } of queue) {
				const exported = yield* exportsOf(source, current);

				if (exported === undefined || exported.find("export=") !== undefined)
					return current === module ? undefined : [];

				// Another branch can lead to the same module through a public entry.
				const key = `${exported.path}:${Arr.sort(entries.keys(), Order.Number).join()}`;

				if (seen.has(key)) continue;

				seen.add(key);
				const own = exported.find(name);
				const { route: linked, value: chain } = yield* traced(
					own === undefined
						? Effect.succeed("erased" as const)
						: link(source, own, visiting),
				);
				passThrough({ entries: new Map(), isProven: linked.isProven });

				// A module's own export hides `export *`, so a broken one has no substitute.
				if (chain === "invalid") return [];

				const value = chain === "erased" ? undefined : chain.at(-1);

				if (chain !== "erased" && value !== undefined) {
					values.set(value.id, chain);
					// Only the branch with the value shows whether it is public.
					passThrough({ entries, isProven: true });
					passThrough(linked);
					continue;
				}

				for (const star of name === "default" ? [] : exported.stars) {
					if (star.typeOnly) continue;

					if (star.module === undefined) return [];

					if (star.route !== undefined)
						passThrough({ entries: new Map(), isProven: star.route.isProven });

					queue.push({
						module: star.module,
						entries: new Map([...(star.route?.entries ?? []), ...entries]),
					});
				}
			}

			const [chain, ...others] = values.values();

			return chain === undefined || others.length > 0 ? [] : chain;
		});

	/** Like `readExportedValue`, but it reads a value once and keeps its route. */
	const exportedValue = (
		source: Source,
		module: Symbol,
		name: string,
		visiting: ReadonlySet<number>,
	): Effect.Effect<ReadonlyArray<Symbol> | undefined, Failure> =>
		Effect.gen(function* () {
			const known =
				exportedValues.get(source.project) ??
				new Map<string, { readonly chain: ReadonlyArray<Symbol>; readonly route: Route }>();
			exportedValues.set(source.project, known);
			const key = `${module.id}:${name}`;
			const cached = known.get(key);

			if (cached !== undefined) {
				passThrough(cached.route);

				return cached.chain;
			}

			const { route: own, value: chain } = yield* traced(
				readExportedValue(source, module, name, visiting),
			);
			passThrough(own);

			if (chain !== undefined && chain.length > 0) known.set(key, { chain, route: own });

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
				whole:
					path !== undefined &&
					!path.endsWith(".json") &&
					(yield* localPathOf(path)) !== undefined,
			};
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

			const text = yield* workspace
				.read(readableOf(`${directory}/package.json`))
				.pipe(Effect.orElseSucceed((): string | undefined => undefined));
			const found =
				text === undefined
					? yield* packageAt(directory)
					: { directory, manifest: readModuleMap(withoutByteOrderMark(text)), text };
			packages.set(directory, found);

			return found;
		});

	const packageOf = (absolutePath: string) =>
		Effect.gen(function* () {
			const found = yield* packageAt(absolutePath);
			const path =
				found === undefined
					? undefined
					: yield* localPathOf(`${found.directory}/package.json`);

			if (found !== undefined && path !== undefined) files.set(path, found.text);

			return typeof found?.manifest?.name === "string" ? found.manifest.name : undefined;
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
			const { route: own, value: chain } = yield* traced(resolve(source, callee));
			passThrough(own);
			const target = chain.at(-1);

			if (target === undefined) return false;

			let isDoubtful = false;

			// Only the entries on this route count, so other files cannot change the answer.
			for (const { isProven, module } of own.entries.values()) {
				for (const namespace of namespaces) {
					const match = yield* traced(
						Effect.gen(function* () {
							const found = (yield* memberOf(source, module, namespace))?.at(-1);

							return (
								found !== undefined &&
								isNamespace(found) &&
								(yield* memberOf(source, found, name))?.at(-1)?.id === target.id
							);
						}),
					);

					if (match.value && match.isProven && isProven) return true;

					isDoubtful ||= match.value;
				}
			}

			// The function has the right name, but only some conditions make it the public one.
			if (isDoubtful) route.isProven = false;

			return isDoubtful;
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
		readableOf,
		localPathOf,
		accept,
		load,
		symbolAt,
		chainOf,
		resolve,
		typePathsOf,
		// What a description shows does not decide an id.
		follow: (source: Source, reference: Identifier) =>
			Effect.map(traced(follow(source, reference)), ({ value }) => value),
		record,
		declarationOf,
		valueOf,
		stringOf,
		literalPropertyOf,
		packageOf,
		isOwn,
		isOwnMake,
		traced,
		mappings,
		/** Marks the current lookup, because its value has a source that analysis did not read. */
		distrust: () => {
			route.isProven = false;
		},
		/** Whether every import that a lookup outside `traced` used leads to one file. */
		isProven: () => route.isProven,
	};
};

export type Reader = ReturnType<typeof makeReader>;
