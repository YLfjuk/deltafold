// Freezes a package's `next` docs and API reference as a released version:
// pnpm run docs:snapshot <pkg> <version>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";

const [pkg, version] = process.argv.slice(2);

if (pkg === undefined || version === undefined) {
	console.error(styleText("red", "Usage: pnpm run docs:snapshot <pkg> <version>"));
	process.exit(1);
}

const next = `content/docs/packages/${pkg}/versions/next`;
const out = `content/snapshots/${pkg}/${version}`;

if (!existsSync(next)) {
	console.error(styleText("red", `${next} does not exist.`));
	process.exit(1);
}

// A published snapshot stays as it was released.
if (existsSync(out)) {
	console.error(styleText("red", `${out} already exists.`));
	process.exit(1);
}

cpSync(next, out, { recursive: true });

// The changelog heading for 1.2.0 has the anchor #120.
const meta = {
	title: version,
	root: "version",
	pages: ["...", `[Changelog](/docs/packages/${pkg}/changelog#${version.replaceAll(".", "")})`],
};
writeFileSync(`${out}/meta.json`, `${JSON.stringify(meta)}\n`);

/** Runs a Node.js script with this process's Node.js, which needs no shell on Windows. */
const run = (script: string, args: ReadonlyArray<string>) =>
	execFileSync(process.execPath, [fileURLToPath(script), ...args], { stdio: "inherit" });

const apiReference = import.meta.resolve("@deltafold/api-reference/package.json");
const { bin } = JSON.parse(readFileSync(fileURLToPath(apiReference), "utf8"));

run(new URL(bin["api-reference"], apiReference).href, ["package", pkg, "--out", `${out}/api`]);
run(import.meta.resolve("vite-plus/bin"), ["fmt", out]);

console.log(styleText("green", `Snapshot written to ${out}`));
