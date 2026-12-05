import { defineRule } from "@oxlint/plugins";

import { packageName } from "./manifest.ts";
import { isInternal, tagKeyOf } from "./tag-key.ts";
import type { TagKey } from "./tag-key.ts";

export const tagName = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Require tagged errors and services to use `<package name>/<declared name>` as a literal tag.",
		},
		fixable: "code",
		messages: {
			mismatch: 'Use the literal tag "{{expected}}".',
		},
	},
	create(context) {
		const name = packageName(context.physicalFilename);
		const check = (declaration: TagKey | undefined) => {
			if (name === undefined || declaration === undefined || isInternal(declaration.key))
				return;

			const expected = `${name}/${declaration.name}`;
			const { key } = declaration;

			if (key.type === "Literal" && key.value === expected) return;

			context.report({
				node: key,
				messageId: "mismatch",
				data: { expected },
				fix: (fixer) => fixer.replaceText(key, JSON.stringify(expected)),
			});
		};

		return {
			ClassDeclaration: (node) => check(tagKeyOf(node)),
			ClassExpression: (node) => check(tagKeyOf(node)),
			VariableDeclarator: (node) => check(tagKeyOf(node)),
		};
	},
});
