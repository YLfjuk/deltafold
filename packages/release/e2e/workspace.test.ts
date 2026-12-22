import { describe, expect, it } from "vite-plus/test";

import { diagnostics, workspace } from "./__fixtures__/workspace.ts";

describe("diagnostics", () => {
	it("hides the fixture on disk from the compiler", () => {
		const { files } = workspace();
		files.delete("packages/widgets/.deltafold/versions/1.2.0.ts");

		expect(diagnostics(files).join("\n")).toMatch(/Cannot find module '[^']*1\.2\.0/);
	});

	it("uses the generated config over a root tsconfig.json in the workspace", () => {
		const { files } = workspace();
		const expected = diagnostics(files);
		files.set("tsconfig.json", '{ "files": ["missing.ts"] }');

		expect(diagnostics(files)).toEqual(expected);
	});
});
