// Starts the Oxlint language server through effect-tsgo, so the editor loads the Effect rules
// that vite.config.ts enables. The Oxc editor extension runs this file with Node and `--lsp`.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const manifestPath = require.resolve("@effect/tsgo/package.json");
const { bin } = require(manifestPath);
const server = spawn(
	process.execPath,
	[join(dirname(manifestPath), bin["effect-tsgo"]), "vp", "lint", ...process.argv.slice(2)],
	{ stdio: "inherit" },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => server.kill(signal));
}

server.on("exit", (code) => {
	process.exitCode = code ?? 1;
});
