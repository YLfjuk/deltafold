import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const names = new Map<string, string | undefined>();

const read = (directory: string): string | undefined => {
	try {
		const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));

		return typeof manifest === "object" &&
			manifest !== null &&
			"name" in manifest &&
			typeof manifest.name === "string"
			? manifest.name
			: undefined;
	} catch {
		return undefined;
	}
};

/** The name in the nearest `package.json` that declares one. */
export const packageName = (filename: string): string | undefined => {
	const directory = dirname(filename);

	if (names.has(directory)) return names.get(directory);

	const parent = dirname(directory);
	const name = read(directory) ?? (parent === directory ? undefined : packageName(directory));
	names.set(directory, name);

	return name;
};

/** Each package declares its name as a literal in this file. */
export const isPackageConfig = (filename: string) =>
	filename.replaceAll("\\", "/").endsWith("/src/configs/package.ts");
