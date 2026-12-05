import { RuleTester } from "oxlint/plugins-dev";

import { suppressionReason } from "../src/suppression-reason.ts";

new RuleTester().run("suppression-reason", suppressionReason, {
	valid: [
		"// oxlint-disable-next-line no-debugger -- the debugger is the point\ndebugger;",
		"/* eslint-disable no-console -- a CLI prints to the console */",
		"// oxlint-enable no-debugger",
		"// disable the cache before each run",
	],
	invalid: [
		{
			code: "// oxlint-disable-next-line no-debugger\ndebugger;",
			errors: [{ messageId: "missing" }],
		},
		{ code: "/* eslint-disable */", errors: [{ messageId: "missing" }] },
		{
			code: "x; // oxlint-disable-line no-unused-expressions --",
			errors: [{ messageId: "missing" }],
		},
	],
});
