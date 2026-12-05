import { RuleTester } from "oxlint/plugins-dev";

import { packageConfig } from "../src/package-config.ts";
import { widgets } from "./__fixtures__/widgets.ts";

const filename = widgets("src/configs/package.ts");

new RuleTester().run("package-config", packageConfig, {
	valid: [
		{ filename, code: 'export const name = "@fixture/widgets";' },
		{ filename, code: 'export const packageConfig = { name: "@fixture/widgets" } as const;' },
		{ filename: widgets("src/other.ts"), code: 'export const name = "anything";' },
	],
	invalid: [
		{
			filename,
			code: 'export const name = "@fixture/gadgets";',
			output: 'export const name = "@fixture/widgets";',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: 'export const packageConfig = { name: "widgets" } as const;',
			output: 'export const packageConfig = { name: "@fixture/widgets" } as const;',
			errors: [{ messageId: "mismatch" }],
		},
	],
});
