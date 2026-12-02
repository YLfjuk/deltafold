import type { Document } from "../document.ts";

export const formats = ["markdown", "html"] as const;

export type Format = (typeof formats)[number];

/** Loads only the chosen format's renderer and its dependencies. */
export const renderers = {
	markdown: () => import("./markdown.ts"),
	html: () => import("./html.ts"),
} as const satisfies Record<
	Format,
	() => Promise<{ readonly render: (document: Document) => string }>
>;
