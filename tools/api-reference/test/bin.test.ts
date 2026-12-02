import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url));

// spawnSync blocks the test runner, so the child gets its own limit, inside the test's.
const timeout = 20_000;

let cwd = "";

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("api-reference", () => {
	it.each([
		["package", "release", "--out="],
		["workspace", "--out", "  "],
	])(
		"refuses an empty --out without touching the working directory: %s",
		(...args) => {
			cwd = mkdtempSync(join(tmpdir(), "api-reference-"));
			writeFileSync(join(cwd, "sentinel.txt"), "kept");
			const result = spawnSync(process.execPath, [bin, ...args], {
				cwd,
				encoding: "utf8",
				timeout,
			});

			expect(result.error).toBeUndefined();
			expect(result.status).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`).toContain("must not be empty");
			expect(readdirSync(cwd)).toStrictEqual(["sentinel.txt"]);
		},
		timeout + 5000,
	);
});
