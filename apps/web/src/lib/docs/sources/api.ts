import { defineDocs } from "fumadocs-mdx/macro";

/** The `next` docs' API reference, which `api-reference workspace` generates from package source. */
export const api = defineDocs({ dir: ".generated/api" });
