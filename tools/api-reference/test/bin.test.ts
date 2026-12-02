import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url));

let cwd = "";

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("api-reference", () => {
	it.each([
		["package", "release", "--out="],
		["workspace", "--out", "  "],
	])("refuses an empty --out without touching the working directory: %s", (...args) => {
		cwd = mkdtempSync(join(tmpdir(), "api-reference-"));
		writeFileSync(join(cwd, "sentinel.txt"), "kept");
		const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" });

		expect(result.status).not.toBe(0);
		expect(`${result.stdout}${result.stderr}`).toContain("must not be empty");
		expect(readdirSync(cwd)).toStrictEqual(["sentinel.txt"]);
	});
});
