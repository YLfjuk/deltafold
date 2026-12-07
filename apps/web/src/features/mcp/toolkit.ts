import { Effect } from "effect";
import { Toolkit } from "effect/ai";

import { DocsCatalog } from "./catalog";
import { GetMigrationGuide, getMigrationGuide } from "./tools/get-migration-guide";
import { GetPage, getPage } from "./tools/get-page";
import { ListPackages, listPackages } from "./tools/list-packages";
import { SearchDocs, searchDocs } from "./tools/search-docs";

/** The tools that the MCP server and WebMCP both offer. */
export const tools = Toolkit.make(ListPackages, GetMigrationGuide, SearchDocs, GetPage);

export const handlers = tools.toLayer(
	Effect.gen(function* () {
		const catalog = yield* DocsCatalog;

		return tools.of({
			list_packages: () => listPackages,
			get_migration_guide: getMigrationGuide,
			search_docs: searchDocs(catalog),
			get_page: getPage(catalog),
		});
	}),
);
