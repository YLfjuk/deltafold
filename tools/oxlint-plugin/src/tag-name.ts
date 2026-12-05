import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { packageName } from "./manifest.ts";
import { collectEffectModules, isInternal, tagKeyOf } from "./tag-key.ts";

/** `<package>/<name>`, or `<package>/<scope>/<name>` with lowercase scope segments. */
const isTag = (tag: string, pkg: string, name: string) => {
	if (!tag.startsWith(`${pkg}/`) || !tag.endsWith(`/${name}`)) return false;

	const scope = tag.slice(pkg.length + 1, tag.length - name.length - 1);

	return scope === "" || /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/.test(scope);
};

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
		const effect = new Map<string, string>();
		const check = (node: ESTree.Node) => {
			const declaration = tagKeyOf(node, effect);

			if (name === undefined || declaration === undefined || isInternal(declaration.key))
				return;

			const expected = `${name}/${declaration.name}`;
			const { key } = declaration;

			if (
				key.type === "Literal" &&
				typeof key.value === "string" &&
				isTag(key.value, name, declaration.name)
			)
				return;

			context.report({
				node: key,
				messageId: "mismatch",
				data: { expected },
				fix: (fixer) => fixer.replaceText(key, JSON.stringify(expected)),
			});
		};

		return {
			ImportDeclaration: (node) => collectEffectModules(node, effect),
			ClassDeclaration: check,
			ClassExpression: check,
			VariableDeclarator: check,
		};
	},
});
