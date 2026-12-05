import { RuleTester } from "oxlint/plugins-dev";

import { tagName } from "../src/tag-name.ts";
import { widgets } from "./__fixtures__/widgets.ts";

const filename = widgets("src/errors.ts");
const effect = 'import { Context, Data, Schema } from "effect";\n';

new RuleTester().run("tag-name", tagName, {
	valid: [
		{
			filename,
			code:
				effect +
				'class ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
		},
		{
			filename,
			code: effect + 'class Bare extends Data.TaggedError("@fixture/widgets/Bare")<{}> {}',
		},
		{
			filename,
			code:
				effect +
				'const Workspace = Context.Service<Workspace>("@fixture/widgets/Workspace");',
		},
		{ filename, code: effect + "const TypeId = `~${PackageConfig.name}/Handler`;" },
		{
			filename,
			code:
				effect +
				'class Internal extends Context.Service<Internal, {}>()("~@fixture/widgets/Internal") {}',
		},
		{ filename, code: effect + 'class Plain extends Base("Other") {}' },
		{
			filename,
			code:
				effect +
				'class Output extends Context.Service<Output, {}>()("@fixture/widgets/cli/Output") {}',
		},
		{
			filename,
			code: 'import * as Schema from "effect/Schema";\nclass ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
		},
		{
			filename,
			code: 'import { Schema } from "other";\nclass ReadFailed extends Schema.TaggedError<ReadFailed>()("ReadFailed", {}) {}',
		},
	],
	invalid: [
		{
			filename,
			code:
				effect +
				"class ReadFailed extends Schema.TaggedError<ReadFailed>()(`${PackageConfig.name}/ReadFailed`, {}) {}",
			output:
				effect +
				'class ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code:
				effect +
				'class WriteFailed extends Schema.TaggedError<WriteFailed>()("@fixture/widgets/ReadFailed", {}) {}',
			output:
				effect +
				'class WriteFailed extends Schema.TaggedError<WriteFailed>()("@fixture/widgets/WriteFailed", {}) {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code:
				effect +
				'class Output extends Context.Service<Output, {}>()("@fixture/widgets/Cli/Output") {}',
			output:
				effect +
				'class Output extends Context.Service<Output, {}>()("@fixture/widgets/Output") {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code:
				effect +
				'const Settlement = Context.Reference<Settlement>("Settlement", { defaultValue });',
			output:
				effect +
				'const Settlement = Context.Reference<Settlement>("@fixture/widgets/Settlement", { defaultValue });',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: effect + 'class Bare extends Data.TaggedError("Bare")<{}> {}',
			output: effect + 'class Bare extends Data.TaggedError("@fixture/widgets/Bare")<{}> {}',
			errors: [{ messageId: "mismatch" }],
		},
	],
});
