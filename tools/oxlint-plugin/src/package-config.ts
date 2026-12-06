import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { isPackageConfig, packageName } from "./manifest.ts";

export const packageConfig = defineRule({
	meta: {
		type: "problem",
		docs: {
			description: "Require `src/configs/package.ts` to declare the name in `package.json`.",
		},
		fixable: "code",
		messages: {
			mismatch: 'Declare the name in package.json, "{{expected}}".',
		},
	},
	create(context) {
		const expected = isPackageConfig(context.physicalFilename)
			? packageName(context.physicalFilename)
			: undefined;

		if (expected === undefined) return {};

		const check = (key: ESTree.Node, value: ESTree.Node | null) => {
			if (key.type !== "Identifier" || key.name !== "name" || value === null) return;

			if (value.type === "Literal" && value.value === expected) return;

			context.report({
				node: value,
				messageId: "mismatch",
				data: { expected },
				fix: (fixer) => fixer.replaceText(value, JSON.stringify(expected)),
			});
		};

		return {
			VariableDeclarator: (node) => check(node.id, node.init),
			Property: (node) => check(node.key, node.value),
		};
	},
});
