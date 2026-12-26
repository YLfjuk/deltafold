import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setup as setupAttest } from "@ark/attest";

export { teardown } from "@ark/attest";

/** Gives each run its own cache, because attest clears the cache when it starts. */
export const setup = () => {
	const cacheDir = mkdtempSync(join(tmpdir(), "deltafold-attest-"));

	process.env["ATTEST_CACHE_DIR"] = cacheDir;
	// `teardown` prepends the listener that reads the cache to update baselines.
	process.once("exit", () => {
		rmSync(cacheDir, { recursive: true, force: true });
	});
	setupAttest({ checker: "tsgo", shouldFormat: false });
};
