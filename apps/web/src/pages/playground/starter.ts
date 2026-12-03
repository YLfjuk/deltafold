import type { Files } from "@/features/workspace";

const folder = "./starter-files/";

const fixtures = import.meta.glob<string>("./starter-files/*", {
	query: "?raw",
	import: "default",
	eager: true,
});

/** A small consumer project and a scripted upgrade to try in the playground. */
export const starterFiles: Files = new Map(
	Object.entries(fixtures).map(([path, content]) => [path.slice(folder.length), content]),
);

/** The file the playground opens first. */
export const defaultPath = "migrate.sh";
