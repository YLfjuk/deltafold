import { Effect, FileSystem } from "effect";
import type { API } from "typescript/async";

import { request } from "./request.ts";

/**
 * TypeScript 7.1 crashes when it opens a file that belongs to no configured project, if
 * its search passed a config that no project retains. Such a config selects no files, or is
 * composite and leaves the file out: https://github.com/microsoft/TypeScript/issues/65054.
 *
 * Returns the configs above `files` that can cause this. An earlier snapshot that opens
 * them as projects retains them and the configs they reference.
 */
export const unretainedConfigs = (api: API, files: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const found = new Set<string>();
		const byDirectory = new Map<
			string,
			ReadonlyArray<{
				readonly path: string;
				readonly files: ReadonlySet<string>;
				readonly composite: boolean;
			}>
		>();

		const configsIn = (directory: string) =>
			Effect.gen(function* () {
				const known = byDirectory.get(directory);

				if (known !== undefined) return known;

				const configs = [];

				for (const name of ["tsconfig.json", "jsconfig.json"]) {
					const path = `${directory}/${name}`;

					if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false)))) continue;

					const { fileNames, options } = yield* request(() => api.parseConfigFile(path));
					configs.push({
						path,
						files: new Set<string>(fileNames),
						composite: options.composite === true,
					});
				}

				byDirectory.set(directory, configs);

				return configs;
			});

		const search = (file: string) =>
			Effect.gen(function* () {
				let directory = file;

				// TypeScript's own search also ends at `node_modules`.
				while (directory.includes("/") && !directory.endsWith("/node_modules")) {
					directory = directory.slice(0, directory.lastIndexOf("/"));

					for (const config of yield* configsIn(directory)) {
						if (config.files.has(file)) return;

						if (config.files.size === 0 || config.composite) found.add(config.path);
					}
				}
			});

		for (const file of files) yield* search(file);

		return [...found];
	});
