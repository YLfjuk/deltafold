import type { ESTree } from "@oxlint/plugins";

const modules = new Set(["Context", "Data", "Schema"]);

/** Effect's `Context`, `Data`, and `Schema` modules, by their local names in one file. */
export type EffectModules = ReadonlyMap<string, string>;

/** Records the local names that `node` gives to Effect's `Context`, `Data`, and `Schema`. */
export const collectEffectModules = (
	node: ESTree.ImportDeclaration,
	locals: Map<string, string>,
) => {
	const source = node.source.value;

	if (source !== "effect" && !source.startsWith("effect/")) return;

	for (const specifier of node.specifiers) {
		const name =
			specifier.type === "ImportSpecifier"
				? specifier.imported.type === "Identifier"
					? specifier.imported.name
					: specifier.imported.value
				: specifier.type === "ImportNamespaceSpecifier"
					? source.slice("effect/".length)
					: undefined;

		if (name !== undefined && modules.has(name)) locals.set(specifier.local.name, name);
	}
};

const isMember = (
	node: ESTree.Node,
	effect: EffectModules,
	module: string,
	properties: ReadonlyArray<string>,
) =>
	node.type === "MemberExpression" &&
	!node.computed &&
	node.object.type === "Identifier" &&
	effect.get(node.object.name) === module &&
	node.property.type === "Identifier" &&
	properties.includes(node.property.name);

/**
 * The tag or key argument of `Schema.TaggedError<…>(…)(tag, …)`,
 * `Context.Service<…>()(key)`, `Data.TaggedError(tag)`, `Context.Service<…>(key)`, or
 * `Context.Reference<…>(key, …)`.
 */
const keyOf = (node: ESTree.Node | null, effect: EffectModules): ESTree.Node | undefined => {
	if (node?.type !== "CallExpression") return undefined;

	const { callee } = node;
	const curried =
		callee.type === "CallExpression" &&
		(isMember(callee.callee, effect, "Schema", ["TaggedError"]) ||
			isMember(callee.callee, effect, "Context", ["Service"]));
	const direct =
		isMember(callee, effect, "Data", ["TaggedError"]) ||
		isMember(callee, effect, "Context", ["Service", "Reference"]);

	return curried || direct ? node.arguments[0] : undefined;
};

export type TagKey = {
	readonly name: string;
	readonly key: ESTree.Node;
};

/** The declared name and key of a tagged error class or a service, if `node` declares one. */
export const tagKeyOf = (node: ESTree.Node, effect: EffectModules): TagKey | undefined => {
	const declared =
		node.type === "ClassDeclaration" || node.type === "ClassExpression"
			? { id: node.id, value: node.superClass }
			: node.type === "VariableDeclarator"
				? { id: node.id, value: node.init }
				: undefined;

	if (declared?.id?.type !== "Identifier") return undefined;

	const key = keyOf(declared.value, effect);

	return key === undefined ? undefined : { name: declared.id.name, key };
};

/** Internal ids such as `~deltafold/Handler` are not tags. */
export const isInternal = (key: ESTree.Node) =>
	(key.type === "Literal" && typeof key.value === "string" && key.value.startsWith("~")) ||
	(key.type === "TemplateLiteral" && key.quasis[0]?.value.raw.startsWith("~") === true);
