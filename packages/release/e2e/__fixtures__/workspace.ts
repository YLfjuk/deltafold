import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";

import releaseManifest from "@deltafold/release/package.json" with { type: "json" };
import { memoryFs } from "../../test/__fixtures__/memory-fs.ts";

const releaseDirectory = fileURLToPath(
	new URL(".", import.meta.resolve("@deltafold/release/package.json")),
);
const fixtureDirectory = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(fixtureDirectory, "workspace").replaceAll("\\", "/");

export const fixtureText = (path: string) =>
	readFileSync(resolve(fixtureDirectory, path), "utf8").replaceAll("\r\n", "\n");

export const generatedFixtureText = (path: string) =>
	fixtureText(path).replace("{{releaseVersion}}", releaseManifest.version);

export const workspace = (options?: Parameters<typeof memoryFs>[1]) => {
	const initial = Object.fromEntries(
		readdirSync(root, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => {
				const path = resolve(entry.parentPath, entry.name).replaceAll("\\", "/");
				const relative = path.slice(root.length + 1);
				return [
					relative,
					relative.endsWith("/versions/index.ts")
						? generatedFixtureText(`workspace/${relative}`)
						: fixtureText(`workspace/${relative}`),
				];
			}),
	);
	return memoryFs(initial, options);
};

/** TypeScript reads release output from memory and dependencies through normal package exports. */
export const diagnostics = (files: ReadonlyMap<string, string>) => {
	const configPath = `${root}/tsconfig.json`;
	const sources = [...files.keys()].filter((path) => path.endsWith(".ts"));
	const config = JSON.stringify({
		extends: resolve(fixtureDirectory, "../../../../tsconfig.base.json"),
		compilerOptions: {
			lib: ["ES2022", "DOM"],
			paths: {
				"@deltafold/release": [
					resolve(releaseDirectory, releaseManifest.exports["."]["@deltafold/dev.src"]),
				],
				"@deltafold/release/changelog": [
					resolve(
						releaseDirectory,
						releaseManifest.exports["./changelog"]["@deltafold/dev.src"],
					),
				],
				"@deltafold/release/npm": [
					resolve(
						releaseDirectory,
						releaseManifest.exports["./npm"]["@deltafold/dev.src"],
					),
				],
			},
		},
		files: sources,
	});
	using api = new API({ cwd: root });
	using snapshot = api.createSnapshot({
		fileSystem: createFileSystemLayer(
			// A map, because the layer rejects a path given twice. The generated config wins.
			[
				...new Map([
					...[...files].map(([path, text]) => [`${root}/${path}`, text] as const),
					[configPath, config],
				]),
			],
			// Hides the fixture on disk, so a file missing from `files` is missing to the compiler.
			{ removedPaths: [root] },
		),
		openProjects: [configPath],
	});
	const project = snapshot.getConfiguredProject(configPath);

	if (project === undefined) throw new Error("Missing fixture compiler project");

	// The packages the workspace imports are checked by their own typecheck.
	const checked = sources.map((path) => `${root}/${path}`);

	return [
		...project.program.getConfigFileParsingDiagnostics(),
		...project.program.getProgramDiagnostics(),
		...checked.flatMap((path) => project.program.getSyntacticDiagnostics(path)),
		...checked.flatMap((path) => project.program.getSemanticDiagnostics(path)),
	].map((diagnostic) => diagnostic.text);
};
