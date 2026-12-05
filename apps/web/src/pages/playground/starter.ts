import type { Files } from "@/features/workspace";

const folder = "./__fixtures__/";

const fixtures = import.meta.glob<string>("./__fixtures__/*", {
	query: "?raw",
	import: "default",
	eager: true,
});

export const starterFiles: Files = new Map(
	Object.entries(fixtures).map(([path, content]) => [path.slice(folder.length), content]),
);

export const defaultPath = "migrate.sh";
