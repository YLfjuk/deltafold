import { createRequire } from "node:module";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Array as Arr, Effect, FileSystem, Order, Schema } from "effect";
import { Application, LogLevel, TSConfigReader } from "typedoc";
import { describe, expect, it } from "vite-plus/test";

const require = createRequire(import.meta.url);

const atLeast11_0_8 = (version: string) => {
	const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);

	return major > 11 || (major === 11 && (minor > 0 || patch >= 8));
};

describe("TypeDoc's minimatch dependency", () => {
	it("includes the fixes for GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4", () => {
		const { version } = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))(
			createRequire(require.resolve("typedoc"))("minimatch/package.json"),
		);

		expect(version).toSatisfy(atLeast11_0_8);
	});

	it("expands an entry point glob through nested directories", async () => {
		const entryPoints = await Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = (yield* fs.makeTempDirectoryScoped()).replaceAll("\\", "/");
			yield* fs.makeDirectory(`${root}/src/a/deep`, { recursive: true });

			for (const file of ["index.ts", "a/one.ts", "a/one.test.ts", "a/deep/two.ts"]) {
				yield* fs.writeFileString(`${root}/src/${file}`, "export {};\n");
			}

			yield* fs.writeFileString(
				`${root}/tsconfig.json`,
				JSON.stringify({ include: ["src"] }),
			);
			const app = yield* Effect.promise(() =>
				Application.bootstrap(
					{
						tsconfig: `${root}/tsconfig.json`,
						entryPoints: [`${root}/src/**/*.ts`],
						exclude: ["**/*.test.ts"],
						logLevel: LogLevel.Error,
					},
					[new TSConfigReader()],
				),
			);
			const fileNames = (app.getEntryPoints() ?? []).map(({ sourceFile }) =>
				sourceFile.fileName.slice(sourceFile.fileName.lastIndexOf("/src/") + 1),
			);

			return Arr.sort(fileNames, Order.String);
		}).pipe(
			Effect.scoped,
			// oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test runs one program
			Effect.provide(NodeFileSystem.layer),
			Effect.runPromise,
		);

		expect(entryPoints).toStrictEqual(["src/a/deep/two.ts", "src/a/one.ts", "src/index.ts"]);
	});
});
