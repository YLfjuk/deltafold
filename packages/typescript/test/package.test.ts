import { describe, expect, it } from "@effect/vitest";

import manifest from "../package.json" with { type: "json" };
import * as PackageConfig from "../src/configs/package.ts";

describe("@deltafold/typescript package", () => {
	it("names the package as package.json does", () => {
		expect(PackageConfig.name).toBe(manifest.name);
	});
});
