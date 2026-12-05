import { fileURLToPath } from "node:url";

import { createGenerator, remarkAutoTypeTable } from "fumadocs-typescript";
import { remark } from "remark";
import remarkMdx from "remark-mdx";
import { describe, expect, it } from "vite-plus/test";

const deltafold = fileURLToPath(new URL("../../../../../packages/deltafold/", import.meta.url));

describe("remarkAutoTypeTable", () => {
	it("freezes a type table from deltafold source into static MDX", async () => {
		const guide = [
			"Pass these options to the executor.",
			"",
			'<auto-type-table path="src/features/execution/executor.ts" name="Options" />',
			"",
		].join("\n");

		const frozen = await remark()
			.use(remarkMdx)
			.use(remarkAutoTypeTable, {
				generator: createGenerator({ tsconfigPath: `${deltafold}tsconfig.json` }),
				options: { basePath: deltafold },
				remarkStringify: true,
			})
			.process({ path: `${deltafold}guide.mdx`, value: guide });

		const output = String(frozen);
		expect(output).not.toContain("<auto-type-table");
		expect(output).toContain("<TypeTable");
		expect(output).toContain("interaction");
		expect(output).toContain("observers");
	}, 60_000);
});
