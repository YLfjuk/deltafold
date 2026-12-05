import type { ESTree } from "@oxlint/plugins";

const isMember = (node: ESTree.Node, object: string, properties: ReadonlyArray<string>) =>
	node.type === "MemberExpression" &&
	!node.computed &&
	node.object.type === "Identifier" &&
	node.object.name === object &&
	node.property.type === "Identifier" &&
	properties.includes(node.property.name);

/**
 * The tag or key argument of `Schema.TaggedError<…>(…)(tag, …)`,
 * `Context.Service<…>()(key)`, `Data.TaggedError(tag)`, `Context.Service<…>(key)`, or
 * `Context.Reference<…>(key, …)`.
 */
const keyOf = (node: ESTree.Node | null): ESTree.Node | undefined => {
	if (node?.type !== "CallExpression") return undefined;

	const { callee } = node;
	const curried =
		callee.type === "CallExpression" &&
		(isMember(callee.callee, "Schema", ["TaggedError"]) ||
			isMember(callee.callee, "Context", ["Service"]));
	const direct =
		isMember(callee, "Data", ["TaggedError"]) ||
		isMember(callee, "Context", ["Service", "Reference"]);

	return curried || direct ? node.arguments[0] : undefined;
};

export type TagKey = {
	readonly name: string;
	readonly key: ESTree.Node;
};

/** The declared name and key of a tagged error class or a service, if `node` declares one. */
export const tagKeyOf = (node: ESTree.Node): TagKey | undefined => {
	const declared =
		node.type === "ClassDeclaration" || node.type === "ClassExpression"
			? { id: node.id, value: node.superClass }
			: node.type === "VariableDeclarator"
				? { id: node.id, value: node.init }
				: undefined;

	if (declared?.id?.type !== "Identifier") return undefined;

	const key = keyOf(declared.value);

	return key === undefined ? undefined : { name: declared.id.name, key };
};

/** Internal ids such as `~deltafold/Handler` are not tags. */
export const isInternal = (key: ESTree.Node) =>
	(key.type === "Literal" && typeof key.value === "string" && key.value.startsWith("~")) ||
	(key.type === "TemplateLiteral" && key.quasis[0]?.value.raw.startsWith("~") === true);
