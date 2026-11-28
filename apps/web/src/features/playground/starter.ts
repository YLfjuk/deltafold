import type { Files } from "./runtime";

const folder = "./__fixtures__/starter/";

const fixtures = import.meta.glob<string>("./__fixtures__/starter/*", {
	query: "?raw",
	import: "default",
	eager: true,
});

/** A small consumer project and a scripted upgrade to try in the playground. */
export const starterFiles: Files = new Map(
	Object.entries(fixtures).map(([path, content]) => [path.slice(folder.length), content]),
);
