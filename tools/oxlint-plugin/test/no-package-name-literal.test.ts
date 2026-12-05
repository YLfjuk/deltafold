import { RuleTester } from "oxlint/plugins-dev";

import { noPackageNameLiteral } from "../src/no-package-name-literal.ts";
import { widgets } from "./__fixtures__/widgets.ts";

const filename = widgets("src/spans.ts");

new RuleTester().run("no-package-name-literal", noPackageNameLiteral, {
	valid: [
		{ filename, code: "const span = `${PackageConfig.name}/run`;" },
		{ filename, code: 'import { x } from "@fixture/widgets/internal";' },
		{ filename, code: 'const other = "@fixture/widgets-extra/run";' },
		{
			filename,
			code: 'import { Schema } from "effect";\nclass ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
		},
		{ filename, code: 'type Tag = "@fixture/widgets/ReadFailed";' },
		{
			filename: widgets("src/configs/package.ts"),
			code: 'export const name = "@fixture/widgets";',
		},
	],
	invalid: [
		{
			filename,
			code: 'const span = "@fixture/widgets/run";',
			errors: [{ messageId: "literal" }],
		},
		{
			filename,
			code: "const message = `@fixture/widgets: ${reason}`;",
			errors: [{ messageId: "literal" }],
		},
	],
});
