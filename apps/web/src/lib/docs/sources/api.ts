import { defineDocs } from "fumadocs-mdx/macro";

/** `api-reference workspace` generates this API reference for the `next` docs from package source. */
export const api = defineDocs({ dir: ".generated/api" });
