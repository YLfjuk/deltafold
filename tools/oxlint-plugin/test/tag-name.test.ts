import { tagName } from "../src/tag-name.ts";
import { tester, widgets } from "./__fixtures__/tester.ts";

const filename = widgets("src/errors.ts");

tester.run("tag-name", tagName, {
	valid: [
		{
			filename,
			code: 'class ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
		},
		{ filename, code: 'class Bare extends Data.TaggedError("@fixture/widgets/Bare")<{}> {}' },
		{
			filename,
			code: 'const Workspace = Context.Service<Workspace>("@fixture/widgets/Workspace");',
		},
		{ filename, code: "const TypeId = `~${PackageConfig.name}/Handler`;" },
		{
			filename,
			code: 'class Internal extends Context.Service<Internal, {}>()("~@fixture/widgets/Internal") {}',
		},
		{ filename, code: 'class Plain extends Base("Other") {}' },
	],
	invalid: [
		{
			filename,
			code: "class ReadFailed extends Schema.TaggedError<ReadFailed>()(`${PackageConfig.name}/ReadFailed`, {}) {}",
			output: 'class ReadFailed extends Schema.TaggedError<ReadFailed>()("@fixture/widgets/ReadFailed", {}) {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: 'class WriteFailed extends Schema.TaggedError<WriteFailed>()("@fixture/widgets/ReadFailed", {}) {}',
			output: 'class WriteFailed extends Schema.TaggedError<WriteFailed>()("@fixture/widgets/WriteFailed", {}) {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: 'class Output extends Context.Service<Output, {}>()("@fixture/widgets/cli/Output") {}',
			output: 'class Output extends Context.Service<Output, {}>()("@fixture/widgets/Output") {}',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: 'const Settlement = Context.Reference<Settlement>("Settlement", { defaultValue });',
			output: 'const Settlement = Context.Reference<Settlement>("@fixture/widgets/Settlement", { defaultValue });',
			errors: [{ messageId: "mismatch" }],
		},
		{
			filename,
			code: 'class Bare extends Data.TaggedError("Bare")<{}> {}',
			output: 'class Bare extends Data.TaggedError("@fixture/widgets/Bare")<{}> {}',
			errors: [{ messageId: "mismatch" }],
		},
	],
});
