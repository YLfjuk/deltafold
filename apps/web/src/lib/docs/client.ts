import { api } from "./sources/api";
import { docs } from "./sources/docs";
import { snapshots } from "./sources/snapshots";

const collections = {
	docs: docs.client(),
	snapshots: snapshots.client(),
	api: api.client(),
};

/** The file a docs page is written in. */
export type DocsFile = {
	readonly collection: keyof typeof collections;
	/** Relative to the collection's folder, so it can differ from the page's path in the docs. */
	readonly path: string;
};

/** The compiled content of a docs page. Works in the browser, unlike `source`. */
export function docsContent(file: DocsFile) {
	return collections[file.collection].getPage(file.path);
}
