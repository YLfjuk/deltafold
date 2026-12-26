import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import url from "node:url";

/**
 * Finds the native compiler of the `typescript` package this package depends on. TypeScript
 * ships the function that locates it, but does not export it, so this imports it by path.
 */
export const findExecutable = async (): Promise<string> => {
	const packageJson = module.createRequire(import.meta.url).resolve("typescript/package.json");
	const location = url.pathToFileURL(
		path.join(path.dirname(packageJson), "lib/getExePath.js"),
	).href;
	const { default: getExePath }: { default: (modules: object) => string } = await import(
		/* @vite-ignore */ location
	);

	return getExePath({ fs, module, path, url });
};
