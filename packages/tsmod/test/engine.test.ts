import { describe, expect, it } from "@effect/vitest";

import { projectInfo } from "../src/engine.ts";

describe("projectInfo", () => {
	it.each([
		{ root: "/", file: "/packages/app/tsconfig.json", config: "packages/app/tsconfig.json" },
		{ root: "C:/", file: "C:\\tsconfig.json", config: "tsconfig.json" },
		{ root: "/work", file: "/work/tsconfig.json", config: "tsconfig.json" },
		{ root: "/work", file: "/work-shared/tsconfig.json", config: "/work-shared/tsconfig.json" },
	])("names $file under $root as $config", ({ root, file, config }) => {
		const workspace = { root, canonical: (path: string) => path };

		expect(projectInfo(workspace, { id: 1, configFileName: file })).toEqual({
			kind: "configured",
			config,
		});
	});
});
