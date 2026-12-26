import { fileURLToPath } from "node:url";

import { describe, expect, it } from "@effect/vitest";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";

const packageDirectory = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/");

/** Omits the workspace's source condition, so packages resolve to their built declarations. */
const config = {
	compilerOptions: {
		target: "ES2022",
		lib: ["ES2022"],
		module: "NodeNext",
		types: [],
		strict: true,
		exactOptionalPropertyTypes: true,
		skipLibCheck: true,
		declaration: true,
		noEmit: true,
	},
};

const compile = (fixture: string) => {
	const configPath = `${packageDirectory}e2e/tsconfig.consumer.json`;
	const files = [`${packageDirectory}e2e/__fixtures__/consumers/${fixture}`];
	using api = new API({ cwd: packageDirectory });
	using snapshot = api.createSnapshot({
		fileSystem: createFileSystemLayer([[configPath, JSON.stringify({ ...config, files })]]),
		openProjects: [configPath],
	});
	const program = snapshot.getConfiguredProject(configPath)?.program;

	if (program === undefined) throw new Error("Missing consumer compiler project");

	return {
		diagnostics: [
			...program.getConfigFileParsingDiagnostics(),
			...program.getProgramDiagnostics(),
			...files.flatMap((file) => program.getSemanticDiagnostics(file)),
		].map((diagnostic) => diagnostic.text),
		// Exported types that the consumer's own declaration files could not name.
		unportable: files.flatMap((file) =>
			program.getDeclarationDiagnostics(file).map((diagnostic) => diagnostic.text),
		),
		packageFiles: program
			.getSourceFileNames()
			.filter((file) => /\/packages\/[^/]+\/(?:src|dist)\//.test(file)),
	};
};

describe("built declarations", () => {
	it.each([
		["core.ts", ["deltafold"]],
		["release.ts", ["deltafold", "release"]],
		["plans.ts", ["deltafold", "release"]],
		["workspace.ts", ["deltafold", "release"]],
		["steps.ts", ["deltafold", "release"]],
	])(
		"type-check %s without workspace sources",
		(fixture, packages) => {
			const { diagnostics, packageFiles } = compile(fixture);
			const loaded = packageFiles.map((file) => file.replace(/^.*\/packages\//, ""));

			expect(diagnostics).toEqual([]);
			expect(loaded.filter((file) => !file.includes("/dist/"))).toEqual([]);
			expect(new Set(loaded.map((file) => file.split("/")[0]))).toEqual(new Set(packages));
		},
		15_000,
	);

	it("lets registration modules emit declarations", () => {
		expect(compile("workspace.ts").unportable).toEqual([]);
	}, 15_000);
});
