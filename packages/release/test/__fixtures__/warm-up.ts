import type { API } from "typescript/async";
import { createFileSystemLayer } from "typescript/fs";

import { workspaceFiles } from "./release-workspace.ts";

export const root = "/workspace";

/** Starts the process and loads the default libraries, so the first test does not wait for it. */
export const warmUp = async (api: API) => {
	const path = `${root}/.deltafold/change.ts`;
	const files = Object.entries(workspaceFiles({}));
	const snapshot = await api.createSnapshot({
		openFiles: [path],
		fileSystem: createFileSystemLayer(files.map(([name, text]) => [`${root}/${name}`, text])),
	});
	const project = await snapshot.getDefaultProjectForFile(path);
	await project?.program.getSemanticDiagnostics(path);
	await snapshot.dispose();
};
