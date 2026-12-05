import type { Document } from "../../documents/index.ts";

export const formats = ["markdown", "html"] as const;

export type Format = (typeof formats)[number];

/** Loads only the chosen format's renderer and its dependencies. */
export const renderers = {
	markdown: () => import("../../documents/renderers/markdown.ts"),
	html: () => import("../../documents/renderers/html.ts"),
} as const satisfies Record<
	Format,
	() => Promise<{ readonly render: (document: Document.Document) => string }>
>;
