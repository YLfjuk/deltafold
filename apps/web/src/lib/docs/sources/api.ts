import { defineDocs } from "fumadocs-mdx/macro";

/** API reference pages that `api-reference workspace` generates from the packages on `main`. */
export const api = defineDocs({ dir: ".generated/api" });
