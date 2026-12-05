import { defineRule } from "@oxlint/plugins";

const directive = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?:\s|$)/;
const reason = /\s--\s*\S/;

export const suppressionReason = defineRule({
	meta: {
		type: "suggestion",
		docs: {
			description: "Require a reason after ` -- ` on every lint suppression comment.",
		},
		messages: {
			missing: "Explain this suppression after ` -- ` on the same comment.",
		},
	},
	create(context) {
		return {
			Program() {
				for (const comment of context.sourceCode.getAllComments()) {
					if (directive.test(comment.value) && !reason.test(comment.value))
						context.report({ node: comment, messageId: "missing" });
				}
			},
		};
	},
});
