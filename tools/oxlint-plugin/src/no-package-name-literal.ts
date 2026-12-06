import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { isPackageConfig, packageName } from "./manifest.ts";
import { collectEffectModules, tagKeyOf } from "./tag-key.ts";

const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);

/** Module specifiers and type positions name packages without repeating a value. */
const exempt = new Set([
	"ImportDeclaration",
	"ImportExpression",
	"ExportNamedDeclaration",
	"ExportAllDeclaration",
	"TSLiteralType",
	"TSImportType",
	"TSExternalModuleReference",
]);

export const noPackageNameLiteral = defineRule({
	meta: {
		type: "suggestion",
		docs: {
			description:
				"Disallow writing the package's own name in strings; read `PackageConfig.name` instead.",
		},
		messages: {
			literal:
				'Read the package name from `PackageConfig.name` instead of writing "{{name}}".',
		},
	},
	create(context) {
		const name = isPackageConfig(context.physicalFilename)
			? undefined
			: packageName(context.physicalFilename);

		if (name === undefined) return {};

		const pattern = new RegExp(String.raw`(?<![\w@/.-])${escape(name)}(?![\w-])`);
		// `tag-name` owns these literals.
		const keys = new Set<ESTree.Node>();
		const effect = new Map<string, string>();
		const collect = (node: ESTree.Node) => {
			const declaration = tagKeyOf(node, effect);

			if (declaration !== undefined) keys.add(declaration.key);
		};
		const check = (node: ESTree.Node, text: string | null, owner: ESTree.Node) => {
			if (text === null || keys.has(owner) || exempt.has(owner.parent?.type ?? "")) return;

			if (pattern.test(text)) context.report({ node, messageId: "literal", data: { name } });
		};

		return {
			ImportDeclaration: (node) => collectEffectModules(node, effect),
			ClassDeclaration: collect,
			ClassExpression: collect,
			VariableDeclarator: collect,
			Literal: (node) => {
				if (typeof node.value === "string") check(node, node.value, node);
			},
			TemplateElement: (node) => check(node, node.value.cooked, node.parent),
		};
	},
});
