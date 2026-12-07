import type { SearchAPI } from "fumadocs-core/search/server";
import { createFromSource } from "fumadocs-core/search/server";

import { source } from "./source";

/** The search index of every docs page, shared by the search route and the MCP server. */
export const docsSearch: SearchAPI = createFromSource(source, { language: "english" });
